import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";

const { mockTx, mockDb, invokeContractMock, cacheGetMock } = vi.hoisted(() => {
  const tx = { select: vi.fn(), insert: vi.fn(), update: vi.fn() };
  return {
    mockTx: tx,
    mockDb: {
      transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      select: vi.fn(),
      insert: vi.fn(),
      query: { courses: { findFirst: vi.fn() }, enrollments: { findFirst: vi.fn() } },
    },
    invokeContractMock: vi.fn(),
    cacheGetMock: vi.fn().mockResolvedValue(null),
  };
});

vi.mock("../../../src/config/database.js", () => ({ db: mockDb }));
vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn(async (_key: string, fn: () => Promise<unknown>) => fn()),
}));
vi.mock("../../../src/config/stellar.js", () => ({
  getPlatformKeypair: vi.fn(() => Keypair.random()),
}));
vi.mock("../../../src/config/index.js", () => ({
  config: {
    STELLAR_NETWORK: "testnet",
    PUBLIC_BASE_URL: "http://localhost:3000",
    STELLAR_CREDENTIAL_CONTRACT_ID: "test-credential-contract",
  },
}));
vi.mock("../../../src/stellar/transactions.js", () => ({
  invokeContract: invokeContractMock,
}));
vi.mock("../../../src/stellar/signatures.js", () => ({
  createMintAuthorization: vi.fn(() => ({
    signature: Buffer.from("sig").toString("base64"),
    nonce: "1",
    timestamp: 1700000000,
  })),
}));
vi.mock("../../../src/modules/webhooks/webhook.service.js", () => ({
  dispatchWebhook: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/modules/badges/badge.service.js", () => ({
  badgeService: { evaluateUserBadges: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));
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
  cacheGet: cacheGetMock,
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheKey: vi.fn((...parts: string[]) => parts.join(":")),
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
}));

import { credentialService } from "../../../src/modules/credentials/credential.service.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../../../src/utils/errors.js";

function makeSelectChain(result: unknown[]) {
  const chain: any = {};
  chain.then = (resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  chain.from = vi.fn().mockReturnValue(chain);
  chain.innerJoin = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockReturnValue(chain);
  chain.groupBy = vi.fn().mockReturnValue(chain);
  chain.orderBy = vi.fn().mockReturnValue(chain);
  chain.for = vi.fn().mockReturnValue(chain);
  return chain;
}

const VALID_STELLAR_ADDRESS = Keypair.random().publicKey();

describe("CredentialService unit tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cacheGetMock.mockResolvedValue(null);
  });

  describe("mint eligibility", () => {
    it("mints a credential on the happy path when all modules are passed", async () => {
      mockTx.select
        .mockReturnValueOnce(
          makeSelectChain([{ id: "sub-1", userId: "u1", quizId: "q1", score: 8 }]),
        )
        .mockReturnValueOnce(
          makeSelectChain([{ id: "q1", courseId: "c1", questions: new Array(10).fill({}) }]),
        )
        .mockReturnValueOnce(
          makeSelectChain([{ id: "c1", modules: [{ id: "m1", title: "M1", description: "", order: 1 }] }]),
        )
        .mockReturnValueOnce(
          makeSelectChain([{ moduleId: "m1", score: 8, questions: new Array(10).fill({}) }]),
        )
        .mockReturnValueOnce(makeSelectChain([]))
        .mockReturnValueOnce(
          makeSelectChain([{ id: "u1", stellarAddress: VALID_STELLAR_ADDRESS }]),
        );

      invokeContractMock.mockResolvedValueOnce("tx-hash-123");
      mockDb.insert.mockReturnValueOnce({
        values: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue([{ id: "cred-1" }]),
        }),
      });

      const res = await credentialService.mint("u1", "c1", "sub-1");

      expect(res.credentialId).toBe("cred-1");
      expect(res.mintTxHash).toBe("tx-hash-123");
      expect(invokeContractMock).toHaveBeenCalledTimes(1);
    });

    it("throws ForbiddenError when quiz score is below passing threshold", async () => {
      mockTx.select
        .mockReturnValueOnce(
          makeSelectChain([{ id: "sub-1", userId: "u1", quizId: "q1", score: 3 }]),
        )
        .mockReturnValueOnce(
          makeSelectChain([{ id: "q1", courseId: "c1", questions: new Array(10).fill({}) }]),
        );

      await expect(credentialService.mint("u1", "c1", "sub-1")).rejects.toThrow(
        ForbiddenError,
      );
    });

    it("throws ConflictError when credential was already minted for the course", async () => {
      mockTx.select
        .mockReturnValueOnce(
          makeSelectChain([{ id: "sub-1", userId: "u1", quizId: "q1", score: 9 }]),
        )
        .mockReturnValueOnce(
          makeSelectChain([{ id: "q1", courseId: "c1", questions: new Array(10).fill({}) }]),
        )
        .mockReturnValueOnce(
          makeSelectChain([{ id: "c1", modules: [{ id: "m1", title: "M1", description: "", order: 1 }] }]),
        )
        .mockReturnValueOnce(
          makeSelectChain([{ moduleId: "m1", score: 9, questions: new Array(10).fill({}) }]),
        )
        .mockReturnValueOnce(makeSelectChain([{ id: "existing-cred" }]));

      await expect(credentialService.mint("u1", "c1", "sub-1")).rejects.toThrow(
        ConflictError,
      );
    });
  });

  describe("batchMint", () => {
    it("returns per-item success and error entries on partial failure", async () => {
      const mintSpy = vi
        .spyOn(credentialService, "mint")
        .mockResolvedValueOnce({
          credentialId: "cred-1",
          nftAssetCode: "CL1234",
          nftIssuer: "GISSUER",
          mintTxHash: "tx-1",
          message: "ok",
        })
        .mockRejectedValueOnce(new ConflictError("Credential already minted for this course"));

      const results = await credentialService.batchMint("u1", [
        { courseId: "c1", submissionId: "s1" },
        { courseId: "c2", submissionId: "s2" },
      ]);

      expect(mintSpy).toHaveBeenCalledTimes(2);
      expect(results[0]).toMatchObject({ courseId: "c1", success: true });
      expect(results[1]).toMatchObject({
        courseId: "c2",
        success: false,
        error: { code: "CONFLICT" },
      });
    });
  });

  describe("listCertificates and getCertificate", () => {
    it("lists earned certificates with verification and download URLs", async () => {
      mockDb.select.mockReturnValueOnce(
        makeSelectChain([
          {
            credentialId: "cred-1",
            courseId: "c1",
            courseTitle: "Stellar 101",
            score: 90,
            issuedAt: new Date("2026-01-01T00:00:00.000Z"),
            nftAssetCode: "CLABCD",
            nftIssuer: "GISSUER",
            mintTxHash: "tx-abc",
          },
        ]),
      );

      const list = await credentialService.listCertificates("u1");
      expect(list).toHaveLength(1);
      expect(list[0]?.verificationUrl).toContain("tx-abc");
      expect(list[0]?.downloadUrl).toContain("cred-1");
    });

    it("returns empty array when user has no certificates", async () => {
      mockDb.select.mockReturnValueOnce(makeSelectChain([]));

      const list = await credentialService.listCertificates("u1");
      expect(list).toEqual([]);
    });

    it("getCertificate returns matching certificate and throws NotFoundError when absent", async () => {
      vi.spyOn(credentialService, "listCertificates").mockResolvedValue([
        {
          credentialId: "cred-1",
          courseId: "c1",
          courseTitle: "Stellar 101",
          score: 90,
          issuedAt: new Date("2026-01-01T00:00:00.000Z"),
          nftAssetCode: "CLABCD",
          nftIssuer: "GISSUER",
          verificationUrl: "https://stellar.expert/explorer/testnet/tx/tx-abc",
          downloadUrl: "http://localhost:3000/api/v1/credentials/cred-1/download",
        },
      ]);

      const found = await credentialService.getCertificate("u1", "cred-1");
      expect(found.credentialId).toBe("cred-1");

      await expect(
        credentialService.getCertificate("u1", "missing-cred"),
      ).rejects.toThrow(NotFoundError);
    });
  });
});
