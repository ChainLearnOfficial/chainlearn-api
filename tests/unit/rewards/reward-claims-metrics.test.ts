import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  mockTransaction,
  mockUpdate,
  mockInvokeContract,
  mockIsCircuitBreakerError,
  mockEnqueueReward,
  mockInc,
} = vi.hoisted(() => ({
  mockTransaction: vi.fn(),
  mockUpdate: vi.fn(),
  mockInvokeContract: vi.fn(),
  mockIsCircuitBreakerError: vi.fn(),
  mockEnqueueReward: vi.fn(),
  mockInc: vi.fn(),
}));

vi.mock("../../../src/config/database.js", () => ({
  db: {
    transaction: mockTransaction,
    update: mockUpdate,
  },
}));

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn(async (_k: string, fn: () => Promise<unknown>) => fn()),
}));

vi.mock("../../../src/audit/index.js", () => ({ auditLog: vi.fn() }));

vi.mock("../../../src/cache/index.js", () => ({
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
  cacheKey: (...p: (string | number)[]) => p.join(":"),
}));

vi.mock("../../../src/services/retry-queue.js", () => ({
  enqueueReward: mockEnqueueReward,
  getQueuedRewardJobs: vi.fn().mockResolvedValue([]),
  estimateProcessingSeconds: (position: number) => (position + 1) * 5,
}));

vi.mock("../../../src/stellar/transactions.js", () => ({
  invokeContract: mockInvokeContract,
}));
vi.mock("../../../src/stellar/client.js", () => ({
  stellarClient: {
    getAccount: vi.fn().mockResolvedValue({}),
  },
}));
vi.mock("../../../src/stellar/signatures.js", () => ({
  createQuizProof: vi.fn().mockReturnValue({ signature: "sig", timestamp: 123 }),
}));
vi.mock("../../../src/stellar/resilience.js", () => ({
  isCircuitBreakerError: mockIsCircuitBreakerError,
}));

vi.mock("../../../src/metrics/index.js", () => ({
  rewardClaimsTotal: { inc: mockInc },
  stellarTxDurationSeconds: { observe: vi.fn() },
}));

vi.mock("../../../src/services/webhook.service.js", () => ({
  dispatchRewardWebhook: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/modules/badges/badge.service.js", () => ({
  badgeService: {
    evaluateUserBadges: vi.fn().mockResolvedValue(undefined),
  },
}));

import {
  processRewardClaim,
  rewardService,
} from "../../../src/modules/rewards/reward.service.js";

function setupValidClaimTransaction() {
  let selectCall = 0;
  const txUpdate = vi.fn().mockReturnValue({
    set: vi.fn().mockReturnValue({
      where: vi.fn().mockResolvedValue(undefined),
    }),
  });
  const txSelect = vi.fn().mockImplementation(() => {
    selectCall++;
    const rows =
      selectCall === 1
        ? [
            {
              id: "sub-1",
              userId: "user-1",
              quizId: "quiz-1",
              score: 5,
              rewardClaimed: false,
              rewardPending: false,
              rewardFailed: false,
            },
          ]
        : selectCall === 2
          ? [{ id: "quiz-1", questions: [1, 2, 3, 4, 5] }]
          : [{ id: "user-1", stellarAddress: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7" }];

    return {
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          for: vi.fn().mockResolvedValue(rows),
          then: (resolve: (v: unknown) => unknown) => resolve(rows),
        }),
      }),
    };
  });

  mockTransaction.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
    cb({ select: txSelect, update: txUpdate }),
  );
  mockUpdate.mockReturnValue({
    set: vi.fn().mockReturnValue({
      where: vi.fn().mockResolvedValue(undefined),
    }),
  });
}

describe("reward_claims_total metrics", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsCircuitBreakerError.mockReturnValue(false);
    mockEnqueueReward.mockResolvedValue(undefined);
    setupValidClaimTransaction();
  });

  it("increments status='failed' when claimReward fails on-chain", async () => {
    mockInvokeContract.mockRejectedValueOnce(new Error("tx_failed"));

    await expect(rewardService.claimReward("user-1", "sub-1")).rejects.toThrow(
      "Failed to process on-chain reward",
    );

    expect(mockInc).toHaveBeenCalledTimes(1);
    expect(mockInc).toHaveBeenCalledWith({ status: "failed" });
  });

  it("increments status='success' when processRewardClaim succeeds", async () => {
    mockInvokeContract.mockResolvedValueOnce({ hash: "tx-hash-123" });

    const result = await processRewardClaim("sub-1", "user-1");

    expect(result).toBe(true);
    expect(mockInc).toHaveBeenCalledTimes(1);
    expect(mockInc).toHaveBeenCalledWith({ status: "success" });
  });

  it("increments status='queued' when processRewardClaim hits circuit breaker", async () => {
    const cbError = new Error("circuit open");
    mockInvokeContract.mockRejectedValueOnce(cbError);
    mockIsCircuitBreakerError.mockReturnValueOnce(true);

    const result = await processRewardClaim("sub-1", "user-1");

    expect(result).toBe(false);
    expect(mockInc).toHaveBeenCalledTimes(1);
    expect(mockInc).toHaveBeenCalledWith({ status: "queued" });
  });

  it("increments status='failed' when processRewardClaim fails with non-circuit-breaker error", async () => {
    mockInvokeContract.mockRejectedValueOnce(new Error("horizon_500"));

    await expect(processRewardClaim("sub-1", "user-1")).rejects.toThrow("horizon_500");

    expect(mockInc).toHaveBeenCalledTimes(1);
    expect(mockInc).toHaveBeenCalledWith({ status: "failed" });
  });
});
