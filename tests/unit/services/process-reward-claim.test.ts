import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@stellar/stellar-sdk", async () => {
  const actual = await vi.importActual<typeof import("@stellar/stellar-sdk")>("@stellar/stellar-sdk");
  return {
    ...actual,
    default: {
      ...actual.default,
      Address: {
        fromString: vi.fn().mockReturnValue({
          toScVal: vi.fn().mockReturnValue("mock-sc-val"),
        }),
      },
      nativeToScVal: vi.fn().mockReturnValue("mock-native-val"),
    },
  };
});

vi.mock("../../../src/config/database.js", () => {
  const mockDb = {
    select: vi.fn(),
    from: vi.fn(),
    where: vi.fn(),
    update: vi.fn(),
    insert: vi.fn(),
    transaction: vi.fn(),
  };
  return { db: mockDb };
});

vi.mock("../../../src/stellar/transactions.js", () => ({
  invokeContract: vi.fn().mockResolvedValue("tx-hash-123"),
}));

vi.mock("../../../src/stellar/signatures.js", () => ({
  createQuizProof: vi.fn().mockReturnValue({ signature: "base64sig" }),
}));

vi.mock("../../../src/stellar/resilience.js", () => ({
  isCircuitBreakerError: vi.fn().mockReturnValue(false),
}));

vi.mock("../../../src/config/index.js", () => ({
  config: {
    STELLAR_REWARD_CONTRACT_ID: "test-reward-contract",
    STELLAR_HORIZON_URL: "https://horizon-testnet.stellar.org",
    STELLAR_SOROBAN_RPC_URL: "https://soroban-testnet.stellar.org",
  },
}));

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock("../../../src/services/retry-queue.js", () => ({
  enqueueReward: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn(),
}));

vi.mock("../../../src/metrics/index.js", () => ({
  rewardClaimsTotal: { inc: vi.fn() },
  stellarTxDurationSeconds: { observe: vi.fn() },
}));

vi.mock("../../../src/cache/index.js", () => ({
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheKey: vi.fn((...parts: string[]) => parts.join(":")),
  cacheKeyPattern: vi.fn((...parts: string[]) => `${parts.join(":")}:*`),
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
  cacheHits: { labels: vi.fn().mockReturnValue({ inc: vi.fn() }) },
  cacheMisses: { labels: vi.fn().mockReturnValue({ inc: vi.fn() }) },
}));

vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn(async (_key: string, fn: () => Promise<any>) => fn()),
}));

import { db } from "../../../src/config/database.js";
import { processRewardClaim, selectSubmissionForUpdate } from "../../../src/modules/rewards/reward.service.js";
import { invokeContract } from "../../../src/stellar/transactions.js";
import { rewardClaimsTotal } from "../../../src/metrics/index.js";
import { rewardService } from "../../../src/modules/rewards/reward.service.js";

const mockDb = vi.mocked(db);

// `Promise.resolve(result)` infers `Promise<any[]>`, so `Promise.then` demands
// `(value: any[]) => …` callbacks — a `Function`-typed parameter is not
// assignable to that. Alias the loose callback type used by the fakes below.
type ThenCallback = (value: any[]) => any;

// Drizzle's `PgUpdateBuilder` carries a pile of `undefined`-typed "unavailable
// in this mode" members, so a purpose-built fake can never satisfy it
// structurally. These fakes intentionally model only the `.set().where()`
// subset the reward service touches, so hand them over loosely.
function fakeUpdateBuilder(): any {
  return {
    set: vi.fn().mockReturnValue({
      where: vi.fn().mockResolvedValue(undefined),
    }),
  };
}

function makeThenable(result: any[]) {
  const obj: any = {};
  obj.then = (resolve: ThenCallback, reject: (reason: any) => any) =>
    Promise.resolve(result).then(resolve, reject);
  obj.select = vi.fn().mockReturnValue(obj);
  obj.from = vi.fn().mockReturnValue(obj);
  obj.where = vi.fn().mockReturnValue(obj);
  obj.for = vi.fn().mockReturnValue(obj);
  obj.update = vi.fn().mockReturnValue(obj);
  obj.set = vi.fn().mockReturnValue(obj);
  return obj;
}

describe("processRewardClaim", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function mockTxWithSelects(selectResults: any[][]) {
    mockDb.transaction.mockImplementation(async (fn: Function) => {
      const tx: any = {};
      for (const result of selectResults) {
        const chain = {
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              for: vi.fn().mockResolvedValue(result),
              then: (r: ThenCallback) => Promise.resolve(result).then(r),
            }),
            then: (r: ThenCallback) => Promise.resolve(result).then(r),
          }),
          then: (r: ThenCallback) => Promise.resolve(result).then(r),
        };
        tx.select = tx.select
          ? tx.select.mockReturnValueOnce(chain)
          : vi.fn().mockReturnValueOnce(chain);
      }
      tx.update = vi.fn().mockReturnValue(fakeUpdateBuilder());
      return fn(tx);
    });
  }

  it("should row-lock the submission lookup for reward claims", async () => {
    const forSpy = vi.fn().mockResolvedValue([{ id: "sub-1" }]);
    const whereSpy = vi.fn().mockReturnValue({ for: forSpy });
    const fromSpy = vi.fn().mockReturnValue({ where: whereSpy });
    const selectSpy = vi.fn().mockReturnValue({ from: fromSpy });
    const tx = { select: selectSpy } as any;

    await selectSubmissionForUpdate(tx, "sub-1", "user-1");

    expect(selectSpy).toHaveBeenCalled();
    expect(fromSpy).toHaveBeenCalled();
    expect(whereSpy).toHaveBeenCalled();
    expect(forSpy).toHaveBeenCalledWith("update");
  });

  it("should return true when submission does not exist", async () => {
    mockTxWithSelects([[]]);
    const result = await processRewardClaim("sub-1", "user-1");
    expect(result).toBe(true);
  });

  it("should return true when reward is already claimed", async () => {
    mockTxWithSelects([
      [{ id: "sub-1", userId: "user-1", score: 5, rewardClaimed: true, quizId: "quiz-1" }],
    ]);
    const result = await processRewardClaim("sub-1", "user-1");
    expect(result).toBe(true);
  });

  it("should return true when quiz does not exist", async () => {
    mockTxWithSelects([
      [{ id: "sub-1", userId: "user-1", score: 5, rewardClaimed: false, quizId: "quiz-1" }],
      [],
    ]);
    const result = await processRewardClaim("sub-1", "user-1");
    expect(result).toBe(true);
  });

  it("should return true when user does not exist", async () => {
    mockTxWithSelects([
      [{ id: "sub-1", userId: "user-1", score: 5, rewardClaimed: false, quizId: "quiz-1" }],
      [{ id: "quiz-1", courseId: "course-1", questions: [{ id: "q1" }] }],
      [],
    ]);
    const result = await processRewardClaim("sub-1", "user-1");
    expect(result).toBe(true);
  });

  it("should successfully process claim and update DB in transaction", async () => {
    mockTxWithSelects([
      [{ id: "sub-1", userId: "user-1", score: 5, rewardClaimed: false, rewardPending: false, quizId: "quiz-1" }],
      [{ id: "quiz-1", courseId: "course-1", questions: [{ id: "q1" }] }],
      [{ id: "user-1", stellarAddress: "GALICE0000000000000000000000000000000000000000000000000000000" }],
    ]);

    const result = await processRewardClaim("sub-1", "user-1");

    expect(result).toBe(true);
    // One transaction for validation/pending and one for updating result
    expect(mockDb.transaction).toHaveBeenCalledTimes(2);
    expect(invokeContract).toHaveBeenCalledWith(
      "test-reward-contract",
      "claim_reward",
      expect.any(Array)
    );
  });

  it("should perform the Stellar invocation after the validation transaction closes", async () => {
    let txActive = false;
    mockDb.transaction.mockImplementation(async (fn: Function) => {
      txActive = true;
      try {
        const selectResults = [
          [{ id: "sub-1", userId: "user-1", score: 5, rewardClaimed: false, rewardPending: false, quizId: "quiz-1" }],
          [{ id: "quiz-1", courseId: "course-1", questions: [{ id: "q1" }] }],
          [{ id: "user-1", stellarAddress: "GALICE0000000000000000000000000000000000000000000000000000000" }],
        ];
        let resultIndex = 0;

        const makeQueryChain = (result: any[]) => {
          const chain: any = {
            then: (resolve: ThenCallback) => Promise.resolve(result).then(resolve),
            for: vi.fn().mockImplementation(() => Promise.resolve(result)),
          };
          chain.select = vi.fn().mockReturnValue(chain);
          chain.from = vi.fn().mockReturnValue(chain);
          chain.where = vi.fn().mockImplementation(() => chain);
          return chain;
        };

        const tx = {
          select: vi.fn().mockImplementation(() => makeQueryChain(selectResults[resultIndex++] ?? [])),
          update: vi.fn().mockReturnValue(fakeUpdateBuilder()),
        } as any;

        return await fn(tx);
      } finally {
        txActive = false;
      }
    });

    vi.mocked(invokeContract).mockImplementation(async () => {
      expect(txActive).toBe(false);
      return "tx-hash-123";
    });

    await processRewardClaim("sub-1", "user-1");
  });

  it("should throw when on-chain transaction fails", async () => {
    mockTxWithSelects([
      [{ id: "sub-1", userId: "user-1", score: 5, rewardClaimed: false, rewardPending: false, quizId: "quiz-1" }],
      [{ id: "quiz-1", courseId: "course-1", questions: [{ id: "q1" }] }],
      [{ id: "user-1", stellarAddress: "GALICE0000000000000000000000000000000000000000000000000000000" }],
    ]);

    vi.mocked(invokeContract).mockRejectedValue(new Error("Stellar error"));

    // Mock the update call that marks the submission as failed
    mockDb.update.mockReturnValue(fakeUpdateBuilder());

    await expect(
      processRewardClaim("sub-1", "user-1")
    ).rejects.toThrow("Stellar error");
  });
});

describe("rewardClaimsTotal metrics (#867)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function setupValidClaimTx(submissionOverrides: Record<string, unknown> = {}) {
    const submission = {
      id: "sub-metric-1",
      userId: "user-metric-1",
      quizId: "quiz-metric-1",
      score: 4,
      rewardClaimed: false,
      rewardPending: false,
      rewardFailed: false,
      ...submissionOverrides,
    };
    const quiz = {
      id: "quiz-metric-1",
      questions: [1, 2, 3, 4],
    };
    const user = {
      id: "user-metric-1",
      stellarAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    };
    const selectResults = [[submission], [quiz], [user]];
    mockDb.transaction.mockImplementation(async (fn: Function) => {
      const tx: any = {};
      for (const result of selectResults) {
        const chain = {
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              for: vi.fn().mockResolvedValue(result),
              then: (r: ThenCallback) => Promise.resolve(result).then(r),
            }),
            then: (r: ThenCallback) => Promise.resolve(result).then(r),
          }),
          then: (r: ThenCallback) => Promise.resolve(result).then(r),
        };
        tx.select = tx.select
          ? tx.select.mockReturnValueOnce(chain)
          : vi.fn().mockReturnValueOnce(chain);
      }
      tx.update = vi.fn().mockReturnValue(fakeUpdateBuilder());
      tx.insert = vi.fn().mockReturnValue({
        values: vi.fn().mockResolvedValue(undefined),
      });
      return fn(tx);
    });
    mockDb.update.mockReturnValue(fakeUpdateBuilder());
  }

  it("increments rewardClaimsTotal with status=success in processRewardClaim", async () => {
    setupValidClaimTx();
    vi.mocked(invokeContract).mockResolvedValueOnce("tx-hash-ok");

    const ok = await processRewardClaim("sub-metric-1", "user-metric-1");

    expect(ok).toBe(true);
    expect(rewardClaimsTotal.inc).toHaveBeenCalledTimes(1);
    expect(rewardClaimsTotal.inc).toHaveBeenCalledWith({ status: "success" });
  });

  it("increments rewardClaimsTotal with status=pending when txHash is pending_indexer_confirmation", async () => {
    setupValidClaimTx();
    vi.mocked(invokeContract).mockResolvedValueOnce("pending_indexer_confirmation");

    const ok = await processRewardClaim("sub-metric-1", "user-metric-1");

    expect(ok).toBe(true);
    expect(rewardClaimsTotal.inc).toHaveBeenCalledTimes(1);
    expect(rewardClaimsTotal.inc).toHaveBeenCalledWith({ status: "pending" });
  });

  it("increments rewardClaimsTotal with status=failed in processRewardClaim before rethrowing", async () => {
    setupValidClaimTx();
    vi.mocked(invokeContract).mockRejectedValueOnce(new Error("horizon down"));

    await expect(processRewardClaim("sub-metric-1", "user-metric-1")).rejects.toThrow("horizon down");
    expect(rewardClaimsTotal.inc).toHaveBeenCalledTimes(1);
    expect(rewardClaimsTotal.inc).toHaveBeenCalledWith({ status: "failed" });
  });

  it("increments rewardClaimsTotal with status=failed on claimReward error path", async () => {
    setupValidClaimTx();
    vi.mocked(invokeContract).mockRejectedValueOnce(new Error("tx rejected"));

    await expect(rewardService.claimReward("user-metric-1", "sub-metric-1")).rejects.toThrow(
      "Failed to process on-chain reward"
    );
    expect(rewardClaimsTotal.inc).toHaveBeenCalledTimes(1);
    expect(rewardClaimsTotal.inc).toHaveBeenCalledWith({ status: "failed" });
  });
});
