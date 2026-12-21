import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockRedisEval, mockRedisZadd } = vi.hoisted(() => ({
  mockRedisEval: vi.fn(),
  mockRedisZadd: vi.fn(),
}));

vi.mock("../../../src/config/redis.js", () => ({
  redis: {
    eval: mockRedisEval,
    zadd: mockRedisZadd,
  },
}));

vi.mock("../../../src/config/database.js", () => ({
  db: {
    update: vi.fn().mockReturnValue({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue(undefined),
      }),
    }),
  },
}));

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

import {
  startRetryProcessor,
  stopRetryProcessor,
  type RetryJob,
} from "../../../src/services/retry-queue.js";

describe("stopRetryProcessor graceful drain", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRedisZadd.mockResolvedValue(1);
  });

  it("waits for an in-flight batch to finish and requeues failed jobs before returning", async () => {
    const job: RetryJob = {
      submissionId: "sub-drain-1",
      userId: "user-drain-1",
      retryCount: 0,
      enqueuedAt: new Date().toISOString(),
    };

    mockRedisEval.mockResolvedValueOnce([JSON.stringify(job)]);

    let resolveJob!: (value: boolean) => void;
    const jobStarted = new Promise<void>((resolve) => {
      void startRetryProcessor(async () => {
        resolve();
        return new Promise<boolean>((res) => {
          resolveJob = res;
        });
      });
    });

    await jobStarted;

    let stopResolved = false;
    const stopPromise = stopRetryProcessor(2_000).then(() => {
      stopResolved = true;
    });

    // Give microtasks a turn — stopRetryProcessor must still be waiting on the in-flight batch.
    await Promise.resolve();
    expect(stopResolved).toBe(false);

    // Complete the job with false so it must be requeued.
    resolveJob(false);
    await stopPromise;

    expect(stopResolved).toBe(true);
    expect(mockRedisZadd).toHaveBeenCalledTimes(1);
    const [, , serialized] = mockRedisZadd.mock.calls[0];
    const requeued = JSON.parse(serialized as string) as RetryJob;
    expect(requeued.submissionId).toBe("sub-drain-1");
    expect(requeued.retryCount).toBe(1);
  });

  it("bounds waiting by timeoutMs so shutdown cannot hang indefinitely", async () => {
    const job: RetryJob = {
      submissionId: "sub-hang-1",
      userId: "user-hang-1",
      retryCount: 0,
      enqueuedAt: new Date().toISOString(),
    };

    mockRedisEval.mockResolvedValueOnce([JSON.stringify(job)]);

    let resolveJob!: (value: boolean) => void;
    const jobStarted = new Promise<void>((resolve) => {
      void startRetryProcessor(async () => {
        resolve();
        return new Promise<boolean>((res) => {
          resolveJob = res;
        });
      });
    });

    await jobStarted;

    const start = Date.now();
    await stopRetryProcessor(50);
    const elapsed = Date.now() - start;

    expect(elapsed).toBeLessThan(1_000);
    // Clean up pending promise
    resolveJob(true);
  });
});
