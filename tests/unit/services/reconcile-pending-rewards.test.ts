import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks ────────────────────────────────────────────────────────────────────

// Hoisted so vi.mock(...) factories below (which are themselves hoisted
// to the top of the module at compile time) can reference these without
// hitting a temporal dead zone.
const {
  mockUpdate,
  mockSet,
  mockWhere,
  mockSelect,
  mockFrom,
  mockWhereSelect,
  mockLimit,
  mockTransaction,
  mockGetTransaction,
  mockEnqueueReward,
} = vi.hoisted(() => ({
  mockUpdate: vi.fn(),
  mockSet: vi.fn(),
  mockWhere: vi.fn(),
  mockSelect: vi.fn(),
  mockFrom: vi.fn(),
  mockWhereSelect: vi.fn(),
  mockLimit: vi.fn(),
  mockTransaction: vi.fn(),
  mockGetTransaction: vi.fn(),
  mockEnqueueReward: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/config/database.js", () => ({
  db: {
    select: vi.fn(() => ({ from: mockFrom })),
    update: mockUpdate,
    transaction: mockTransaction,
  },
}));

vi.mock("../../../src/database/schema.js", () => ({
  quizSubmissions: { id: "id", userId: "userId", score: "score", rewardPending: "rewardPending", rewardClaimed: "rewardClaimed", txHash: "txHash", submittedAt: "submittedAt" },
  users: { id: "userId", credits: "credits" },
}));

vi.mock("drizzle-orm", async () => {
  const actual = await vi.importActual<typeof import("drizzle-orm")>("drizzle-orm");
  return {
    ...actual,
    eq: vi.fn((col, val) => ({ eq: [col, val] })),
    and: vi.fn((...args) => ({ and: args })),
    isNotNull: vi.fn((col) => ({ isNotNull: col })),
    ne: vi.fn((col, val) => ({ ne: [col, val] })),
    sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({ sql: true })),
    lte: vi.fn((col, val) => ({ lte: [col, val] })),
  };
});

vi.mock("../../../src/stellar/client.js", () => ({
  stellarClient: {
    getTransaction: mockGetTransaction,
  },
}));

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock("../../../src/services/retry-queue.js", () => ({
  enqueueReward: mockEnqueueReward,
}));

// ─── Tests ────────────────────────────────────────────────────────────────────

import { reconcilePendingRewards } from "../../../src/jobs/reconcile-pending-rewards.js";
import { db } from "../../../src/config/database.js";

function buildSelectChain(rows: unknown[]) {
  const chain = {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue(rows),
  };
  return chain;
}

describe("reconcilePendingRewards (#207)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdate.mockReturnValue({ set: mockSet });
    mockSet.mockReturnValue({ where: mockWhere });
    mockWhere.mockResolvedValue([]);
    mockTransaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn({
      update: vi.fn().mockReturnValue({ set: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue([]) }) }),
    }));
  });

  it("grants credits when Horizon confirms the transaction as SUCCESS", async () => {
    const pendingChain = buildSelectChain([
      { id: "sub-1", userId: "user-1", txHash: "abc123" },
    ]);
    const badSeqChain = buildSelectChain([]);

    let callCount = 0;
    vi.mocked(db.select).mockImplementation(() => {
      callCount++;
      return (callCount === 1 ? pendingChain : badSeqChain) as any;
    });

    mockGetTransaction.mockResolvedValue({ status: "SUCCESS" });

    await reconcilePendingRewards();

    expect(mockGetTransaction).toHaveBeenCalledWith("abc123");
    expect(mockTransaction).toHaveBeenCalledOnce();
  });

  it("marks submission as failed when Horizon returns FAILED", async () => {
    const pendingChain = buildSelectChain([
      { id: "sub-2", userId: "user-2", txHash: "dead0000" },
    ]);
    const badSeqChain = buildSelectChain([]);

    let callCount = 0;
    vi.mocked(db.select).mockImplementation(() => {
      callCount++;
      return (callCount === 1 ? pendingChain : badSeqChain) as any;
    });

    mockGetTransaction.mockResolvedValue({ status: "FAILED" });

    await reconcilePendingRewards();

    expect(mockGetTransaction).toHaveBeenCalledWith("dead0000");
    expect(mockUpdate).toHaveBeenCalled();
  });

  it("marks submission as failed when Horizon returns NOT_FOUND", async () => {
    const pendingChain = buildSelectChain([
      { id: "sub-3", userId: "user-3", txHash: "notfound" },
    ]);
    const badSeqChain = buildSelectChain([]);

    let callCount = 0;
    vi.mocked(db.select).mockImplementation(() => {
      callCount++;
      return (callCount === 1 ? pendingChain : badSeqChain) as any;
    });

    mockGetTransaction.mockResolvedValue({ status: "NOT_FOUND" });

    await reconcilePendingRewards();

    expect(mockUpdate).toHaveBeenCalled();
  });

  it("does not throw when Horizon is unreachable for a submission", async () => {
    const pendingChain = buildSelectChain([
      { id: "sub-4", userId: "user-4", txHash: "tx-horizon-down" },
    ]);
    const badSeqChain = buildSelectChain([]);

    let callCount = 0;
    vi.mocked(db.select).mockImplementation(() => {
      callCount++;
      return (callCount === 1 ? pendingChain : badSeqChain) as any;
    });

    mockGetTransaction.mockRejectedValue(new Error("Horizon timeout"));

    await expect(reconcilePendingRewards()).resolves.not.toThrow();
    // Submission should stay pending (no update called with failed status)
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("releases bad_seq pending submissions so they can be retried", async () => {
    const pendingChain = buildSelectChain([]);
    const badSeqChain = buildSelectChain([
      { id: "sub-5", userId: "user-5", txHash: "pending_indexer_confirmation" },
    ]);

    let callCount = 0;
    vi.mocked(db.select).mockImplementation(() => {
      callCount++;
      return (callCount === 1 ? pendingChain : badSeqChain) as any;
    });

    await reconcilePendingRewards();

    // Should update the bad_seq entry to clear pending status
    expect(mockUpdate).toHaveBeenCalled();
  });

  it("does nothing when there are no pending submissions", async () => {
    const emptyChain = buildSelectChain([]);
    vi.mocked(db.select).mockImplementation(() => emptyChain as any);

    await reconcilePendingRewards();

    expect(mockGetTransaction).not.toHaveBeenCalled();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("immediately enqueues released bad_seq submissions for retry (#871)", async () => {
    const pendingChain = buildSelectChain([]);
    const badSeqChain = buildSelectChain([
      { id: "sub-badseq-1", userId: "user-1", txHash: "pending_indexer_confirmation" },
      { id: "sub-badseq-2", userId: "user-2", txHash: "pending_indexer_confirmation" },
    ]);

    let callCount = 0;
    vi.mocked(db.select).mockImplementation(() => {
      callCount++;
      return (callCount === 1 ? pendingChain : badSeqChain) as any;
    });

    await reconcilePendingRewards();

    expect(mockSet).toHaveBeenCalledWith({
      rewardPending: false,
      rewardFailed: false,
      txHash: null,
    });
    expect(mockEnqueueReward).toHaveBeenCalledTimes(2);
    expect(mockEnqueueReward).toHaveBeenNthCalledWith(1, {
      submissionId: "sub-badseq-1",
      userId: "user-1",
    });
    expect(mockEnqueueReward).toHaveBeenNthCalledWith(2, {
      submissionId: "sub-badseq-2",
      userId: "user-2",
    });
  });

  it("continues releasing and enqueueing remaining bad_seq rows if one enqueue fails (#871)", async () => {
    const pendingChain = buildSelectChain([]);
    const badSeqChain = buildSelectChain([
      { id: "sub-badseq-a", userId: "user-a", txHash: "pending_indexer_confirmation" },
      { id: "sub-badseq-b", userId: "user-b", txHash: "pending_indexer_confirmation" },
    ]);

    let callCount = 0;
    vi.mocked(db.select).mockImplementation(() => {
      callCount++;
      return (callCount === 1 ? pendingChain : badSeqChain) as any;
    });

    mockEnqueueReward
      .mockRejectedValueOnce(new Error("redis hiccup"))
      .mockResolvedValueOnce(undefined);

    await expect(reconcilePendingRewards()).resolves.toBeUndefined();

    expect(mockEnqueueReward).toHaveBeenCalledTimes(2);
    expect(mockEnqueueReward).toHaveBeenNthCalledWith(2, {
      submissionId: "sub-badseq-b",
      userId: "user-b",
    });
  });
});
