import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";

const redisMock = {
  getdel: vi.fn(),
  setex: vi.fn(),
};

vi.mock("../../../src/config/redis.js", () => ({
  redis: redisMock,
}));

vi.mock("../../../src/config/database.js", () => ({
  db: { query: { users: { findFirst: vi.fn() } }, insert: vi.fn() },
}));

vi.mock("../../../src/utils/auth-attempt-tracker.js", () => ({
  checkAuthLockout: vi.fn().mockResolvedValue({ lockedOut: false }),
  clearAuthFailures: vi.fn().mockResolvedValue(undefined),
  recordAuthFailure: vi.fn().mockResolvedValue(undefined),
}));

import { challengeSchema, verifySchema } from "../../../src/modules/auth/auth.types.js";
import { authService } from "../../../src/modules/auth/auth.service.js";
import { ValidationError } from "../../../src/utils/errors.js";
import { recordAuthFailure } from "../../../src/utils/auth-attempt-tracker.js";

const VALID_ADDRESS = Keypair.random().publicKey();
const WRONG_LENGTH = "GABC123";
const WRONG_PREFIX = "S" + VALID_ADDRESS.slice(1);
// Flip the last character to corrupt the strkey CRC16 checksum while keeping length=56 and prefix='G'.
const BAD_CHECKSUM =
  VALID_ADDRESS.slice(0, 55) + (VALID_ADDRESS[55] === "A" ? "B" : "A");

describe("Stellar address strkey validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("Zod schemas", () => {
    it("accepts a valid Ed25519 Stellar public key", () => {
      expect(challengeSchema.safeParse({ stellarAddress: VALID_ADDRESS }).success).toBe(true);
      expect(
        verifySchema.safeParse({
          stellarAddress: VALID_ADDRESS,
          challengeId: "b2f6c271-11a3-4b92-b60d-8848db490a22",
          signedChallenge: "signed-xdr",
        }).success,
      ).toBe(true);
    });

    it.each([
      ["wrong length", WRONG_LENGTH],
      ["wrong prefix", WRONG_PREFIX],
      ["bad checksum", BAD_CHECKSUM],
    ])("rejects %s in challengeSchema and verifySchema", (_label, addr) => {
      expect(challengeSchema.safeParse({ stellarAddress: addr }).success).toBe(false);
      expect(
        verifySchema.safeParse({
          stellarAddress: addr,
          challengeId: "b2f6c271-11a3-4b92-b60d-8848db490a22",
          signedChallenge: "signed-xdr",
        }).success,
      ).toBe(false);
    });
  });

  describe("AuthService defense-in-depth", () => {
    it("rejects bad-checksum address in createChallenge with ValidationError", async () => {
      await expect(authService.createChallenge(BAD_CHECKSUM)).rejects.toThrow(
        ValidationError,
      );
      expect(redisMock.setex).not.toHaveBeenCalled();
    });

    it("rejects bad-checksum address in verifyChallenge before consuming challenge or recording failure", async () => {
      await expect(
        authService.verifyChallenge(
          BAD_CHECKSUM,
          "b2f6c271-11a3-4b92-b60d-8848db490a22",
          "signed-xdr",
        ),
      ).rejects.toThrow(ValidationError);

      expect(redisMock.getdel).not.toHaveBeenCalled();
      expect(recordAuthFailure).not.toHaveBeenCalled();
    });
  });
});
