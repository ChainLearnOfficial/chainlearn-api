import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockTx, mockDb } = vi.hoisted(() => {
  const tx = { select: vi.fn(), insert: vi.fn(), update: vi.fn() };
  return {
    mockTx: tx,
    mockDb: {
      transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      select: vi.fn(),
      query: { courses: { findFirst: vi.fn() }, enrollments: { findFirst: vi.fn() } },
    },
  };
});

vi.mock("../../../src/config/database.js", () => ({ db: mockDb }));
vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn(async (_key: string, fn: () => Promise<unknown>) => fn()),
}));
vi.mock("../../../src/config/stellar.js", () => ({
  getPlatformKeypair: vi.fn(() => ({ publicKey: () => "GPLATFORM" })),
}));
vi.mock("../../../src/config/index.js", () => ({
  config: {
    STELLAR_NETWORK: "testnet",
    PUBLIC_BASE_URL: "http://localhost:3000",
    STELLAR_CREDENTIAL_CONTRACT_ID: "test-credential-contract",
  },
}));
vi.mock("../../../src/stellar/transactions.js", () => ({ invokeContract: vi.fn() }));
vi.mock("../../../src/stellar/signatures.js", () => ({ createMintAuthorization: vi.fn() }));
vi.mock("../../../src/audit/index.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../src/metrics/index.js", () => ({
  stellarTxDurationSeconds: { observe: vi.fn() },
  credentialsMintedTotal: { inc: vi.fn() },
}));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../../src/utils/request-context.js", () => ({
  getRequestId: vi.fn(() => "test-req-id"),
}));
vi.mock("../../../src/cache/index.js", () => ({
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheKey: vi.fn((...parts: string[]) => parts.join(":")),
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
}));

import { credentialService } from "../../../src/modules/credentials/credential.service.js";
import { ForbiddenError, NotFoundError } from "../../../src/utils/errors.js";

function makeSelectChain(result: unknown[]) {
  const chain: any = {};
  chain.then = (resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  chain.from = vi.fn().mockReturnValue(chain);
  chain.innerJoin = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockReturnValue(chain);
  chain.groupBy = vi.fn().mockReturnValue(chain);
  chain.for = vi.fn().mockReturnValue(chain);
  return chain;
}

describe("CredentialService.mint eligibility guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects minting when the submission is superseded (not returned by active filter)", async () => {
    mockTx.select.mockReturnValueOnce(makeSelectChain([]));

    await expect(
      credentialService.mint("user-1", "course-1", "superseded-sub-1"),
    ).rejects.toThrow(NotFoundError);
  });

  it("rejects minting when only 1 of 2 course modules has a passing submission", async () => {
    mockTx.select
      // 1. active submission
      .mockReturnValueOnce(
        makeSelectChain([{ id: "sub-1", userId: "user-1", quizId: "quiz-1", score: 8 }]),
      )
      // 2. quiz
      .mockReturnValueOnce(
        makeSelectChain([
          { id: "quiz-1", courseId: "course-1", questions: new Array(10).fill({}) },
        ]),
      )
      // 3. course with 2 modules
      .mockReturnValueOnce(
        makeSelectChain([
          {
            id: "course-1",
            modules: [
              { id: "m1", title: "M1", description: "", order: 1 },
              { id: "m2", title: "M2", description: "", order: 2 },
            ],
          },
        ]),
      )
      // 4. course submissions: only m1 passed
      .mockReturnValueOnce(
        makeSelectChain([
          { moduleId: "m1", score: 8, questions: new Array(10).fill({}) },
        ]),
      );

    await expect(
      credentialService.mint("user-1", "course-1", "sub-1"),
    ).rejects.toThrow(ForbiddenError);
  });
});
