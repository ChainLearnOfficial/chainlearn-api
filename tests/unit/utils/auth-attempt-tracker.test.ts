import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRedis = vi.hoisted(() => ({
  ttl: vi.fn(),
  incr: vi.fn(),
  expire: vi.fn(),
  setex: vi.fn(),
  del: vi.fn(),
  zremrangebyscore: vi.fn(),
  zadd: vi.fn(),
  zcard: vi.fn(),
}));

vi.mock("../../../src/config/redis.js", () => ({ redis: mockRedis }));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

import {
  checkAuthLockout,
  recordAuthFailure,
  clearAuthFailures,
} from "../../../src/utils/auth-attempt-tracker.js";
import { auditLog } from "../../../src/audit/index.js";

describe("auth-attempt-tracker (#488, #872)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRedis.zremrangebyscore.mockResolvedValue(0);
    mockRedis.zadd.mockResolvedValue(1);
    mockRedis.expire.mockResolvedValue(1);
  });

  describe("checkAuthLockout", () => {
    it("reports not locked out when no lockout key exists", async () => {
      mockRedis.ttl.mockResolvedValue(-2);
      const result = await checkAuthLockout("GADDRESS");
      expect(result.lockedOut).toBe(false);
    });

    it("reports locked out with the remaining seconds when a lockout is active", async () => {
      mockRedis.ttl.mockResolvedValue(45);
      const result = await checkAuthLockout("GADDRESS");
      expect(result.lockedOut).toBe(true);
      expect(result.retryAfterSeconds).toBe(45);
    });

    it("reports not locked out once the lockout key has expired (ttl 0)", async () => {
      mockRedis.ttl.mockResolvedValue(0);
      const result = await checkAuthLockout("GADDRESS");
      expect(result.lockedOut).toBe(false);
      expect(result.retryAfterSeconds).toBeUndefined();
    });
  });

  describe("recordAuthFailure", () => {
    it("evicts stale entries, records timestamp in ZSET, and does not lock out below threshold", async () => {
      mockRedis.zcard.mockResolvedValue(3);
      const count = await recordAuthFailure("GADDRESS");
      expect(count).toBe(3);
      expect(mockRedis.zremrangebyscore).toHaveBeenCalledWith(
        "auth:attempts:GADDRESS:count",
        "-inf",
        expect.any(Number),
      );
      expect(mockRedis.zadd).toHaveBeenCalledWith(
        "auth:attempts:GADDRESS:count",
        expect.any(Number),
        expect.any(String),
      );
      expect(mockRedis.expire).toHaveBeenCalledWith("auth:attempts:GADDRESS:count", 15 * 60);
      expect(mockRedis.setex).not.toHaveBeenCalled();
      expect(auditLog).not.toHaveBeenCalled();
    });

    it("triggers a 30s lockout and audit log once the sliding window reaches 5 attempts", async () => {
      mockRedis.zcard.mockResolvedValue(5);
      mockRedis.incr.mockResolvedValue(1);

      await recordAuthFailure("GADDRESS");

      expect(mockRedis.incr).toHaveBeenCalledWith("auth:attempts:GADDRESS:escalation");
      expect(mockRedis.setex).toHaveBeenCalledWith(
        "auth:attempts:GADDRESS:lockout",
        30,
        "1",
      );
      expect(auditLog).toHaveBeenCalledWith(
        "auth.lockout_triggered",
        expect.objectContaining({
          stellarAddress: "GADDRESS",
          failedAttempts: 5,
          escalationLevel: 1,
          lockoutSeconds: 30,
        }),
      );
    });

    it("escalates lockout duration across consecutive failures and across window resets", async () => {
      // First lockout (window 1, 5th attempt) -> 30s
      mockRedis.zcard.mockResolvedValue(5);
      mockRedis.incr.mockResolvedValue(1);
      await recordAuthFailure("GADDRESS");
      expect(mockRedis.setex).toHaveBeenLastCalledWith(
        "auth:attempts:GADDRESS:lockout",
        30,
        "1",
      );

      // Next window (count resets to 5 after 15m, but escalation persists at 2) -> 60s
      mockRedis.zcard.mockResolvedValue(5);
      mockRedis.incr.mockResolvedValue(2);
      await recordAuthFailure("GADDRESS");
      expect(mockRedis.setex).toHaveBeenLastCalledWith(
        "auth:attempts:GADDRESS:lockout",
        60,
        "1",
      );

      // Third lockout -> 120s
      mockRedis.zcard.mockResolvedValue(5);
      mockRedis.incr.mockResolvedValue(3);
      await recordAuthFailure("GADDRESS");
      expect(mockRedis.setex).toHaveBeenLastCalledWith(
        "auth:attempts:GADDRESS:lockout",
        120,
        "1",
      );
    });

    it("caps the lockout duration at MAX_LOCKOUT_SECONDS (15 minutes)", async () => {
      mockRedis.zcard.mockResolvedValue(5);
      mockRedis.incr.mockResolvedValue(20);
      await recordAuthFailure("GADDRESS");
      expect(mockRedis.setex).toHaveBeenCalledWith(
        "auth:attempts:GADDRESS:lockout",
        15 * 60,
        "1",
      );
    });
  });

  describe("clearAuthFailures", () => {
    it("deletes count, lockout, and escalation keys", async () => {
      await clearAuthFailures("GADDRESS");
      expect(mockRedis.del).toHaveBeenCalledWith(
        "auth:attempts:GADDRESS:count",
        "auth:attempts:GADDRESS:lockout",
        "auth:attempts:GADDRESS:escalation",
      );
    });
  });
});
