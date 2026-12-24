import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Redis mock — tracks sorted sets, strings, and pipelines in memory so that
// tests can exercise the sliding-window and escalation logic end-to-end.
// ---------------------------------------------------------------------------

const store: Record<string, unknown> = {};
const ttls: Record<string, number> = {};

function zsets(key: string): Array<{ score: number; member: string }> {
  if (!store[key]) store[key] = [];
  return store[key] as Array<{ score: number; member: string }>;
}

const mockRedis = vi.hoisted(() => {
  const _store: Record<string, unknown> = {};
  const _ttls: Record<string, number> = {};

  const impl = {
    _store,
    _ttls,
    ttl: vi.fn(async (key: string) => _ttls[key] ?? -2),
    del: vi.fn(async (...keys: string[]) => {
      for (const k of keys) {
        delete _store[k];
        delete _ttls[k];
      }
    }),
    setex: vi.fn(async (key: string, seconds: number, value: string) => {
      _store[key] = value;
      _ttls[key] = seconds;
    }),
    incr: vi.fn(async (key: string) => {
      _store[key] = ((_store[key] as number) || 0) + 1;
      return _store[key] as number;
    }),
    expire: vi.fn(async (key: string, _seconds: number) => {
      // no-op for in-memory mock
    }),
    zremrangebyscore: vi.fn(
      async (key: string, _min: string | number, max: string | number) => {
        if (!_store[key]) return 0;
        const zset = _store[key] as Array<{ score: number; member: string }>;
        const maxNum = typeof max === "string" ? parseFloat(max) : max;
        const before = zset.length;
        _store[key] = zset.filter((e) => e.score > maxNum);
        return before - (_store[key] as unknown[]).length;
      },
    ),
    zadd: vi.fn(async (key: string, score: number, member: string) => {
      if (!_store[key]) _store[key] = [];
      (_store[key] as Array<{ score: number; member: string }>).push({
        score,
        member,
      });
      return 1;
    }),
    zcard: vi.fn(async (key: string) => {
      if (!_store[key]) return 0;
      return (_store[key] as unknown[]).length;
    }),
    pipeline: vi.fn(() => {
      const cmds: Array<{ method: string; args: unknown[] }> = [];
      const p = {
        zremrangebyscore(...args: unknown[]) {
          cmds.push({ method: "zremrangebyscore", args });
          return p;
        },
        zadd(...args: unknown[]) {
          cmds.push({ method: "zadd", args });
          return p;
        },
        zcard(...args: unknown[]) {
          cmds.push({ method: "zcard", args });
          return p;
        },
        expire(...args: unknown[]) {
          cmds.push({ method: "expire", args });
          return p;
        },
        async exec() {
          const results: Array<[null, unknown]> = [];
          for (const cmd of cmds) {
            const fn = (impl as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[
              cmd.method
            ];
            const result = await fn(...cmd.args);
            results.push([null, result]);
          }
          return results;
        },
      };
      return p;
    }),
  };
  return impl;
});

vi.mock("../../../src/config/redis.js", () => ({ redis: mockRedis }));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

import {
  checkAuthLockout,
  recordAuthFailure,
  clearAuthFailures,
} from "../../../src/utils/auth-attempt-tracker.js";

const ADDR = "GCSBAPA5MWV3IOFPFXFEZ4H7U4NUVJE3Q4FR5MADZRXH6MQDC4X4CHCM";

describe("auth-attempt-tracker sliding window (#872)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const k of Object.keys(mockRedis._store)) delete mockRedis._store[k];
    for (const k of Object.keys(mockRedis._ttls)) delete mockRedis._ttls[k];
  });

  it("does not lock out before MAX_ATTEMPTS_BEFORE_LOCKOUT failures", async () => {
    for (let i = 0; i < 4; i++) {
      await recordAuthFailure(ADDR);
    }
    const status = await checkAuthLockout(ADDR);
    expect(status.lockedOut).toBe(false);
  });

  it("locks out at MAX_ATTEMPTS_BEFORE_LOCKOUT failures", async () => {
    for (let i = 0; i < 5; i++) {
      await recordAuthFailure(ADDR);
    }
    const status = await checkAuthLockout(ADDR);
    expect(status.lockedOut).toBe(true);
    expect(status.retryAfterSeconds).toBe(30);
  });

  it("escalates lockout duration on successive threshold hits", async () => {
    // First lockout — 30s
    for (let i = 0; i < 5; i++) await recordAuthFailure(ADDR);
    expect(mockRedis._ttls[`auth:attempts:${ADDR}:lockout`]).toBe(30);

    // Sixth failure — escalation 2 → 60s
    await recordAuthFailure(ADDR);
    expect(mockRedis._ttls[`auth:attempts:${ADDR}:lockout`]).toBe(60);
  });

  it("escalation persists across window boundaries (paced-attacker scenario)", async () => {
    // Window 1: 5 failures → lockout, escalation = 1 (30s)
    for (let i = 0; i < 5; i++) await recordAuthFailure(ADDR);
    expect(mockRedis._ttls[`auth:attempts:${ADDR}:lockout`]).toBe(30);

    // Simulate window expiry: clear the failures zset (as Redis EXPIRE would),
    // but leave the escalation key (it has a longer TTL).
    delete mockRedis._store[`auth:attempts:${ADDR}:failures`];

    // Window 2: 5 more failures → lockout, escalation = 2 (60s)
    for (let i = 0; i < 5; i++) await recordAuthFailure(ADDR);
    expect(mockRedis._ttls[`auth:attempts:${ADDR}:lockout`]).toBe(60);

    // Window 3: 5 more failures → lockout, escalation = 3 (120s)
    delete mockRedis._store[`auth:attempts:${ADDR}:failures`];
    for (let i = 0; i < 5; i++) await recordAuthFailure(ADDR);
    expect(mockRedis._ttls[`auth:attempts:${ADDR}:lockout`]).toBe(120);
  });

  it("caps lockout at MAX_LOCKOUT_SECONDS", async () => {
    // Escalation 10 → 30 * 2^9 = 15360, capped at 900
    mockRedis._store[`auth:attempts:${ADDR}:escalation`] = 9;
    for (let i = 0; i < 5; i++) await recordAuthFailure(ADDR);
    expect(mockRedis._ttls[`auth:attempts:${ADDR}:lockout`]).toBeLessThanOrEqual(900);
  });

  it("clearAuthFailures removes failures, lockout, and escalation", async () => {
    for (let i = 0; i < 5; i++) await recordAuthFailure(ADDR);
    await clearAuthFailures(ADDR);

    expect(mockRedis._store[`auth:attempts:${ADDR}:failures`]).toBeUndefined();
    expect(mockRedis._store[`auth:attempts:${ADDR}:lockout`]).toBeUndefined();
    expect(mockRedis._store[`auth:attempts:${ADDR}:escalation`]).toBeUndefined();
  });

  it("sliding window prunes old entries (entries outside window do not count)", async () => {
    const fKey = `auth:attempts:${ADDR}:failures`;
    const oldTime = Date.now() - 16 * 60 * 1000; // 16 minutes ago, outside 15-min window
    mockRedis._store[fKey] = Array.from({ length: 4 }, (_, i) => ({
      score: oldTime + i,
      member: `old-${i}`,
    }));

    // These 4 old entries get pruned by zremrangebyscore.  Adding 1 new failure
    // should give a count of 1, not 5 — no lockout.
    await recordAuthFailure(ADDR);
    const status = await checkAuthLockout(ADDR);
    expect(status.lockedOut).toBe(false);
  });

  it("checkAuthLockout returns lockedOut: false when no lockout key exists", async () => {
    const status = await checkAuthLockout(ADDR);
    expect(status.lockedOut).toBe(false);
  });
});
