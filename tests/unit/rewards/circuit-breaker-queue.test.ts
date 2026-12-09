import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  CircuitBreakerOpenError,
  TimeoutError,
  isCircuitBreakerError,
} from "../../../src/utils/resilience.js";
import { toStellarClientError } from "../../../src/stellar/errors.js";

const { state, mockDb, mockInvokeContract, mockEnqueueReward } = vi.hoisted(() => {
  const state = {
    updatedFields: [] as Array<Record<string, unknown>>,
  };

  const mockDb = {
    transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      let selectIdx = 0;
      return cb({
        select: vi.fn(() => {
          selectIdx++;
          const idx = selectIdx;
          return {
            from: vi.fn(() => ({
              where: vi.fn(() => {
                if (idx === 1) {
                  return {
                    for: vi.fn().mockResolvedValue([
                      {
                        id: "sub-1",
                        userId: "user-1",
                        quizId: "quiz-1",
                        score: 1,
                        passed: true,
                        rewardClaimed: false,
                        rewardPending: false,
                      },
                    ]),
                  };
                }
                if (idx === 2) {
                  return Promise.resolve([
                    {
                      id: "quiz-1",
                      questions: [{ id: "q1" }],
                    },
                  ]);
                }
                return Promise.resolve([
                  {
                    id: "user-1",
                    stellarAddress:
                      "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
                  },
                ]);
              }),
            })),
          };
        }),
        update: vi.fn(() => ({
          set: vi.fn((vals: Record<string, unknown>) => {
            state.updatedFields.push(vals);
            return { where: vi.fn().mockResolvedValue(undefined) };
          }),
        })),
      });
    }),
    update: vi.fn(() => ({
      set: vi.fn((vals: Record<string, unknown>) => {
        state.updatedFields.push(vals);
        return { where: vi.fn().mockResolvedValue(undefined) };
      }),
    })),
    query: {
      quizSubmissions: { findFirst: vi.fn() },
    },
  };

  const mockInvokeContract = vi.fn();
  const mockEnqueueReward = vi.fn().mockResolvedValue(undefined);

  return { state, mockDb, mockInvokeContract, mockEnqueueReward };
});

vi.mock("../../../src/config/database.js", () => ({ db: mockDb }));
vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn((_k: string, fn: () => Promise<unknown>) => fn()),
}));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/utils/metrics.js", () => ({
  rewardClaimsTotal: { inc: vi.fn() },
}));
vi.mock("../../../src/utils/request-context.js", () => ({
  getRequestId: vi.fn().mockReturnValue("req-1"),
}));
vi.mock("../../../src/services/retry-queue.js", () => ({
  enqueueReward: mockEnqueueReward,
  getQueuedRewardJobs: vi.fn().mockResolvedValue([]),
  estimateProcessingSeconds: vi.fn().mockReturnValue(30),
}));
vi.mock("../../../src/services/webhook-dispatcher.js", () => ({
  dispatchWebhook: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/stellar/signatures.js", () => ({
  createQuizProof: vi.fn().mockReturnValue({ signature: "sig", timestamp: 1700000000 }),
}));
vi.mock("../../../src/stellar/transactions.js", () => ({
  invokeContract: mockInvokeContract,
}));

import { RewardService } from "../../../src/modules/rewards/reward.service.js";

describe("Circuit breaker & timeout reward claim queueing (#784)", () => {
  let service: RewardService;

  beforeEach(() => {
    vi.clearAllMocks();
    state.updatedFields.length = 0;
    service = new RewardService();
  });

  it("isCircuitBreakerError matches CircuitBreakerOpenError, TimeoutError, and wrapped StellarClientError", () => {
    const breakerErr = new CircuitBreakerOpenError("Circuit breaker is open for Stellar (write)");
    const timeoutErr = new TimeoutError("Operation timed out after 30000ms");

    expect(isCircuitBreakerError(breakerErr)).toBe(true);
    expect(isCircuitBreakerError(timeoutErr)).toBe(true);
    expect(isCircuitBreakerError(toStellarClientError(breakerErr, "Transaction submission failed"))).toBe(true);
    expect(isCircuitBreakerError(toStellarClientError(timeoutErr, "Transaction submission failed"))).toBe(true);
    expect(isCircuitBreakerError(toStellarClientError(new Error("tx_bad_seq"), "Transaction submission failed"))).toBe(false);
  });

  it("queues reward claim instead of marking rewardFailed when write circuit breaker is open", async () => {
    mockInvokeContract.mockRejectedValueOnce(
      new CircuitBreakerOpenError("Circuit breaker is open for Stellar (write)")
    );

    const res = await service.claimReward("user-1", "sub-1");

    expect(res.queued).toBe(true);
    expect(res.txHash).toBeNull();
    expect(mockEnqueueReward).toHaveBeenCalledWith({ submissionId: "sub-1", userId: "user-1" });
    expect(state.updatedFields.some((u) => u.rewardFailed === true)).toBe(false);
  });

  it("queues reward claim when Stellar submission times out (even if wrapped in StellarClientError)", async () => {
    const wrappedTimeout = toStellarClientError(
      new TimeoutError("Operation timed out after 30000ms"),
      "Transaction submission failed"
    );
    mockInvokeContract.mockRejectedValueOnce(wrappedTimeout);

    const res = await service.claimReward("user-1", "sub-1");

    expect(res.queued).toBe(true);
    expect(res.txHash).toBeNull();
    expect(mockEnqueueReward).toHaveBeenCalledWith({ submissionId: "sub-1", userId: "user-1" });
    expect(state.updatedFields.some((u) => u.rewardFailed === true)).toBe(false);
  });

  it("still marks rewardFailed: true and throws for non-breaker submission errors", async () => {
    mockInvokeContract.mockRejectedValueOnce(
      toStellarClientError(new Error("tx_bad_auth"), "Transaction submission failed")
    );

    await expect(service.claimReward("user-1", "sub-1")).rejects.toThrow(
      "Failed to process on-chain reward"
    );
    expect(mockEnqueueReward).not.toHaveBeenCalled();
    expect(state.updatedFields.some((u) => u.rewardFailed === true)).toBe(true);
  });
});
