/**
 * Completion-certificate completeness check (#792).
 *
 * A learner's quiz submissions can include module IDs that are no longer in
 * course.modules (stale or renamed modules). The completeness check must
 * require every defined module, not just a matching count.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockDb } = vi.hoisted(() => ({
  mockDb: {
    select: vi.fn(),
    query: {
      courses: { findFirst: vi.fn() },
      enrollments: { findFirst: vi.fn() },
    },
  },
}));

vi.mock("../../../src/config/database.js", () => ({ db: mockDb }));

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

vi.mock("../../../src/stellar/transactions.js", () => ({
  invokeContract: vi.fn(),
}));

vi.mock("../../../src/stellar/signatures.js", () => ({
  createMintAuthorization: vi.fn(),
}));

vi.mock("../../../src/audit/index.js", () => ({ auditLog: vi.fn() }));

vi.mock("../../../src/metrics/index.js", () => ({
  stellarTxDurationSeconds: { observe: vi.fn() },
  credentialsMintedTotal: { inc: vi.fn() },
}));

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../../src/utils/request-context.js", () => ({
  getRequestId: vi.fn(() => "test-request-id"),
}));

vi.mock("../../../src/cache/index.js", () => ({
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheKey: vi.fn((...parts: string[]) => parts.join(":")),
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/modules/credentials/completion-certificate.js", () => ({
  renderCompletionCertificate: vi.fn().mockResolvedValue(Buffer.from("%PDF-test")),
}));

import { credentialService } from "../../../src/modules/credentials/credential.service.js";
import { NotFoundError } from "../../../src/utils/errors.js";

const userId = "11111111-1111-4111-8111-111111111111";
const courseId = "22222222-2222-4222-8222-222222222222";

function makeThenable(result: unknown[]): any {
  const obj: any = {};
  obj.then = (resolve: (value: unknown[]) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  obj.from = vi.fn().mockReturnValue(obj);
  obj.innerJoin = vi.fn().mockReturnValue(obj);
  obj.where = vi.fn().mockReturnValue(obj);
  obj.groupBy = vi.fn().mockReturnValue(obj);
  return obj;
}

function setup(completedModuleIds: string[]) {
  mockDb.query.courses.findFirst.mockResolvedValue({
    id: courseId,
    title: "Test Course",
    difficulty: "beginner",
    modules: [
      { id: "m1", title: "Module 1", description: "", order: 1 },
      { id: "m2", title: "Module 2", description: "", order: 2 },
    ],
  });
  mockDb.query.enrollments.findFirst.mockResolvedValue(null);

  // select() calls in describeCompletionCertificate:
  // 1. users, 2. submissions, 3. credentials (only reached when complete)
  const users = makeThenable([
    { displayName: "Ada Lovelace", stellarAddress: "GADDRESS" },
  ]);
  const submissions = makeThenable(
    completedModuleIds.map((moduleId) => ({
      moduleId,
      lastSubmittedAt: new Date("2026-01-02T00:00:00Z"),
    })),
  );
  const credentials = makeThenable([]);

  mockDb.select
    .mockReturnValueOnce(users)
    .mockReturnValueOnce(submissions)
    .mockReturnValueOnce(credentials);
}

describe("Completion certificate completeness (#792)", () => {
  beforeEach(() => {
    mockDb.select.mockReset();
    mockDb.query.courses.findFirst.mockReset();
    mockDb.query.enrollments.findFirst.mockReset();
  });

  it("rejects when an orphan submission substitutes for a missing defined module", async () => {
    // m1 done, m2 missing, stale module submitted: count matches (2) but
    // course.modules is not covered.
    setup(["m1", "stale-module"]);

    await expect(
      credentialService.getCompletionCertificate(userId, courseId),
    ).rejects.toThrow(NotFoundError);
  });

  it("rejects when a defined module has no submission", async () => {
    setup(["m1"]);

    await expect(
      credentialService.getCompletionCertificate(userId, courseId),
    ).rejects.toThrow(NotFoundError);
  });

  it("accepts when every defined module is complete, even with extra orphan IDs", async () => {
    setup(["m1", "m2", "stale-module"]);

    const certificate = await credentialService.getCompletionCertificate(userId, courseId);

    expect(certificate.courseId).toBe(courseId);
    expect(certificate.modulesCompleted).toBe("2 of 2");
  });
});
