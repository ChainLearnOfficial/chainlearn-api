/**
 * Behavioral tests for JWT revocation (#215, #877) and score-from-DB enforcement (#219).
 *
 * Uses mocked Redis and DB so tests run hermetically in CI while exercising
 * the real exported functions and types rather than test-local literals.
 */
import { test, describe, expect, beforeEach, vi } from "vitest";

const redisStore = new Map<string, { value: string; expiresAt: number }>();
const zaddEntries: Array<{ key: string; score: number; member: string }> = [];

vi.mock("../../src/config/redis.js", () => ({
  redis: {
    get: vi.fn(async (key: string) => {
      const entry = redisStore.get(key);
      if (!entry) return null;
      if (entry.expiresAt < Date.now()) {
        redisStore.delete(key);
        return null;
      }
      return entry.value;
    }),
    setex: vi.fn(async (key: string, ttl: number, value: string) => {
      redisStore.set(key, { value, expiresAt: Date.now() + ttl * 1000 });
      return "OK";
    }),
    zadd: vi.fn(async (key: string, score: number, member: string) => {
      zaddEntries.push({ key, score, member });
      return 1;
    }),
  },
}));

vi.mock("../../src/utils/lock.js", () => ({
  withLock: vi.fn(async (_key: string, fn: () => Promise<unknown>) => fn()),
}));

const mockTransaction = vi.fn();
vi.mock("../../src/config/database.js", () => ({
  db: {
    transaction: (...args: unknown[]) => mockTransaction(...args),
  },
}));

vi.mock("../../src/config/stellar.js", () => ({
  getHorizonServer: () => ({}),
  getSorobanServer: () => ({}),
  getNetworkPassphrase: () => "Test SDF Network ; September 2015",
  getPlatformKeypair: () => ({ publicKey: () => "GTEST" }),
  stellarServer: {},
  sorobanServer: {},
  platformKeypair: { publicKey: () => "GTEST" },
}));

vi.mock("../../src/config/index.js", () => ({
  config: {
    NODE_ENV: "test",
    REWARDS_CONTRACT_ID: "",
    STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  },
}));

import { revokeToken, isTokenRevoked } from "../../src/middleware/auth.js";
import { enqueueReward, type RetryJob } from "../../src/services/retry-queue.js";
import { processRewardClaim } from "../../src/modules/rewards/reward.service.js";
import { redis } from "../../src/config/redis.js";

describe("JWT Revocation (#215, #877)", () => {
  beforeEach(() => {
    redisStore.clear();
    zaddEntries.length = 0;
    vi.clearAllMocks();
  });

  test("revokeToken writes jti to Redis denylist with given TTL", async () => {
    await revokeToken("test-jti-uuid-1234", 3600);

    expect(redis.setex).toHaveBeenCalledWith(
      "jwt:revoked:test-jti-uuid-1234",
      3600,
      "1",
    );
  });

  test("isTokenRevoked returns true for revoked jti and false for unknown/undefined jti", async () => {
    const jti = "revoked-jti-5678";
    expect(await isTokenRevoked(jti)).toBe(false);
    expect(await isTokenRevoked(undefined)).toBe(false);

    await revokeToken(jti, 3600);

    expect(await isTokenRevoked(jti)).toBe(true);
    expect(await isTokenRevoked("unknown-jti")).toBe(false);
  });

  test("revokeToken tracks multiple distinct jtis independently", async () => {
    await revokeToken("jti-a", 100);
    await revokeToken("jti-b", 200);
    await revokeToken("jti-c", 300);

    expect(redis.setex).toHaveBeenCalledTimes(3);
    expect(await isTokenRevoked("jti-a")).toBe(true);
    expect(await isTokenRevoked("jti-b")).toBe(true);
    expect(await isTokenRevoked("jti-c")).toBe(true);
  });

  test("revokeToken clamps non-positive TTLs to at least 1 second", async () => {
    await revokeToken("jti-expired", -42);
    await revokeToken("jti-zero", 0);

    expect(redis.setex).toHaveBeenCalledWith("jwt:revoked:jti-expired", 1, "1");
    expect(redis.setex).toHaveBeenCalledWith("jwt:revoked:jti-zero", 1, "1");
    expect(await isTokenRevoked("jti-expired")).toBe(true);
  });
});

describe("RetryJob & processRewardClaim score-from-DB (#219, #877)", () => {
  beforeEach(() => {
    zaddEntries.length = 0;
    vi.clearAllMocks();
  });

  test("enqueueReward serializes a RetryJob without a caller-supplied score field", async () => {
    await enqueueReward({ submissionId: "sub-1", userId: "user-1" });

    expect(zaddEntries).toHaveLength(1);
    const parsed = JSON.parse(zaddEntries[0].member) as RetryJob & Record<string, unknown>;
    expect(parsed.submissionId).toBe("sub-1");
    expect(parsed.userId).toBe("user-1");
    expect(parsed.retryCount).toBe(0);
    expect(typeof parsed.id).toBe("string");
    expect(typeof parsed.createdAt).toBe("string");
    expect(Object.keys(parsed)).not.toContain("score");
  });

  test("processRewardClaim queries the database and short-circuits idempotently when submission is absent or ineligible", async () => {
    mockTransaction.mockResolvedValueOnce(null);

    const claimed = await processRewardClaim("sub-missing", "user-1");

    expect(claimed).toBe(true);
    expect(mockTransaction).toHaveBeenCalledTimes(1);
  });
});
