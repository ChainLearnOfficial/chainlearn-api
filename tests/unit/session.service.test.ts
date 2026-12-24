import { describe, test, expect, vi, beforeEach } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { NotFoundError } from "../../src/utils/errors.js";

// ── hoisted mocks (vi.mock factories run before module body) ────────────────
const {
  mockInsert,
  mockSelect,
  mockUpdate,
  mockRedisGet,
  mockRedisSetex,
  mockRevokeToken,
  mockRevokeRefreshFamily,
} = vi.hoisted(() => ({
  mockInsert: vi.fn(),
  mockSelect: vi.fn(),
  mockUpdate: vi.fn(),
  mockRedisGet: vi.fn(),
  mockRedisSetex: vi.fn(),
  mockRevokeToken: vi.fn(),
  mockRevokeRefreshFamily: vi.fn(),
}));

vi.mock("../../src/config/database.js", () => ({
  db: {
    insert: mockInsert,
    select: mockSelect,
    update: mockUpdate,
  },
}));

// ── mock redis (lastActive throttle gate) ────────────────────────────────────
vi.mock("../../src/config/redis.js", () => ({
  redis: {
    get: mockRedisGet,
    setex: mockRedisSetex,
  },
}));

vi.mock("../../src/middleware/auth.js", () => ({
  revokeToken: mockRevokeToken,
}));

// ── mock refresh-token service (family revocation + TTL constant) ────────────
vi.mock("../../src/modules/auth/refresh-token.service.js", () => ({
  REFRESH_TOKEN_TTL_SECONDS: 7 * 24 * 60 * 60,
  revokeRefreshFamily: mockRevokeRefreshFamily,
}));

// ── mock logger ───────────────────────────────────────────────────────────────
vi.mock("../../src/utils/logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn() },
}));

// ── import SUT after mocks ────────────────────────────────────────────────────
import {
  SessionService,
  SESSION_TTL_MS,
} from "../../src/modules/auth/session.service.js";

// ── helpers ───────────────────────────────────────────────────────────────────
function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "sess-1",
    userId: "user-1",
    tokenId: "tok-1",
    familyId: null,
    deviceInfo: "Mozilla/5.0",
    ipAddress: "127.0.0.1",
    lastActive: new Date("2024-01-01"),
    createdAt: new Date("2024-01-01"),
    revokedAt: null,
    ...overrides,
  };
}

/** Fluent builder so each db method returns the next chained call. */
function buildSelectChain(rows: unknown[]) {
  const chain = {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockResolvedValue(rows),
  };
  return chain;
}

function buildInsertChain() {
  const chain = {
    values: vi.fn().mockReturnThis(),
    onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
  };
  return chain;
}

/**
 * revokeSession awaits the where() result directly (no orderBy), so its
 * select chain resolves the rows at where() rather than returning itself.
 */
function buildRevokeSelectChain(rows: unknown[]) {
  return {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockResolvedValue(rows),
  };
}

function buildUpdateChain() {
  const chain = {
    set: vi.fn().mockReturnThis(),
    where: vi.fn().mockResolvedValue(undefined),
  };
  return chain;
}

// ─────────────────────────────────────────────────────────────────────────────
describe("SessionService (#574/#818)", () => {
  let svc: SessionService;

  beforeEach(() => {
    svc = new SessionService();
    vi.clearAllMocks();
    mockRedisGet.mockResolvedValue(null);
    mockRedisSetex.mockResolvedValue("OK");
    mockRevokeToken.mockResolvedValue(undefined);
    mockRevokeRefreshFamily.mockResolvedValue(undefined);
  });

  // ── track ──────────────────────────────────────────────────────────────────
  describe("track", () => {
    test("upserts session row with correct userId and tokenId when not throttled", async () => {
      const chain = buildInsertChain();
      mockInsert.mockReturnValue(chain);

      await svc.track("user-1", "tok-1", "Chrome", "1.2.3.4");

      expect(mockInsert).toHaveBeenCalledOnce();
      expect(chain.values).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user-1", tokenId: "tok-1" }),
      );
      expect(chain.onConflictDoUpdate).toHaveBeenCalledOnce();
      // Marks the throttle window so subsequent requests skip the DB write.
      expect(mockRedisSetex).toHaveBeenCalledWith(
        "session:last-active:tok-1",
        5 * 60,
        "1",
      );
    });

    test("persists familyId so a login maps to exactly one refresh-family row", async () => {
      const chain = buildInsertChain();
      mockInsert.mockReturnValue(chain);

      await svc.track("user-1", "tok-1", "Chrome", "1.2.3.4", "fam-1");

      expect(chain.values).toHaveBeenCalledWith(
        expect.objectContaining({ familyId: "fam-1" }),
      );
    });

    test("does not write to the database while the throttle marker is live (#818)", async () => {
      mockRedisGet.mockResolvedValue("1");
      const chain = buildInsertChain();
      mockInsert.mockReturnValue(chain);

      // Repeated authenticated requests carrying the same token.
      await svc.track("user-1", "tok-1", "Chrome", "1.2.3.4");
      await svc.track("user-1", "tok-1", "Chrome", "1.2.3.4");
      await svc.track("user-1", "tok-1", "Chrome", "1.2.3.4");

      expect(mockRedisGet).toHaveBeenCalledTimes(3);
      expect(mockInsert).not.toHaveBeenCalled();
      expect(mockUpdate).not.toHaveBeenCalled();
      expect(mockRedisSetex).not.toHaveBeenCalled();
    });

    test("swallows db errors so a tracking failure never rejects", async () => {
      mockInsert.mockReturnValue({
        values: vi.fn().mockReturnValue({
          onConflictDoUpdate: vi.fn().mockRejectedValue(new Error("DB down")),
        }),
      });

      // Must not throw
      await expect(
        svc.track("user-1", "tok-1", null, null),
      ).resolves.toBeUndefined();
    });

    test("swallows redis throttle-gate errors too", async () => {
      mockRedisGet.mockRejectedValue(new Error("Redis down"));
      const chain = buildInsertChain();
      mockInsert.mockReturnValue(chain);

      await expect(
        svc.track("user-1", "tok-1", null, null),
      ).resolves.toBeUndefined();
    });

    test("accepts null deviceInfo and ipAddress", async () => {
      const chain = buildInsertChain();
      mockInsert.mockReturnValue(chain);

      await svc.track("user-1", "tok-1", null, null);

      expect(chain.values).toHaveBeenCalledWith(
        expect.objectContaining({ deviceInfo: null, ipAddress: null }),
      );
    });
  });

  // ── refreshSession ─────────────────────────────────────────────────────────
  describe("refreshSession (#818)", () => {
    test("moves the family's session row onto the minted jti instead of inserting a new row", async () => {
      const chain = buildUpdateChain();
      mockUpdate.mockReturnValue(chain);

      await svc.refreshSession("fam-1", "jti-after-refresh", "Chrome", "2.3.4.5");

      expect(mockUpdate).toHaveBeenCalledOnce();
      expect(chain.set).toHaveBeenCalledWith(
        expect.objectContaining({
          tokenId: "jti-after-refresh",
          deviceInfo: "Chrome",
          ipAddress: "2.3.4.5",
        }),
      );
      expect(mockInsert).not.toHaveBeenCalled();
    });

    test("swallows db errors so a failed refresh-collapse never rejects", async () => {
      mockUpdate.mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockRejectedValue(new Error("DB down")),
        }),
      });

      await expect(
        svc.refreshSession("fam-1", "jti-x", null, null),
      ).resolves.toBeUndefined();
    });
  });

  // ── listSessions ───────────────────────────────────────────────────────────
  describe("listSessions", () => {
    test("returns mapped SessionSummary array for active sessions", async () => {
      const row = makeSession();
      mockSelect.mockReturnValue(buildSelectChain([row]));

      const result = await svc.listSessions("user-1", "tok-1");

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        id: "sess-1",
        deviceInfo: "Mozilla/5.0",
        ipAddress: "127.0.0.1",
        current: true,
      });
    });

    test("marks session as current when tokenId matches currentTokenId", async () => {
      const rows = [makeSession({ tokenId: "tok-current" }), makeSession({ id: "sess-2", tokenId: "tok-other" })];
      mockSelect.mockReturnValue(buildSelectChain(rows));

      const result = await svc.listSessions("user-1", "tok-current");

      expect(result[0].current).toBe(true);
      expect(result[1].current).toBe(false);
    });

    test("marks no session as current when currentTokenId is undefined", async () => {
      mockSelect.mockReturnValue(buildSelectChain([makeSession()]));

      const result = await svc.listSessions("user-1");

      expect(result[0].current).toBe(false);
    });

    test("returns empty array when user has no active sessions", async () => {
      mockSelect.mockReturnValue(buildSelectChain([]));

      const result = await svc.listSessions("user-1");

      expect(result).toEqual([]);
    });

    test("queries with a last-active cutoff at the token TTL so dead sessions are excluded (#818)", async () => {
      const chain = buildSelectChain([makeSession()]);
      mockSelect.mockReturnValue(chain);

      const before = Date.now();
      await svc.listSessions("user-1", "tok-1");
      const after = Date.now();

      // Render the real drizzle predicate to SQL so the dead-session cutoff
      // is pinned: dropping gt(sessions.lastActive, now - SESSION_TTL_MS)
      // from listSessions must fail this assertion.
      const [predicate] = chain.where.mock.calls[0];
      const { sql, params } = new PgDialect().sqlToQuery(
        predicate as SQL,
      );

      expect(sql).toContain('"sessions"."user_id" = $');
      expect(sql).toContain('"sessions"."revoked_at" is null');
      expect(sql).toContain('"sessions"."last_active" > $');
      expect(params[0]).toBe("user-1");

      const cutoffParam = params[1] as string | Date;
      const cutoff = cutoffParam instanceof Date
        ? cutoffParam.getTime()
        : new Date(cutoffParam).getTime();
      expect(cutoff).toBeGreaterThanOrEqual(before - SESSION_TTL_MS);
      expect(cutoff).toBeLessThanOrEqual(after - SESSION_TTL_MS);
      expect(SESSION_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
    });
  });

  // ── revokeSession ──────────────────────────────────────────────────────────
  describe("revokeSession", () => {
    test("marks session revoked and calls revokeToken with the row's current tokenId", async () => {
      const row = makeSession();
      mockSelect.mockReturnValue(buildRevokeSelectChain([row]));
      mockUpdate.mockReturnValue(buildUpdateChain());

      await svc.revokeSession("user-1", "sess-1");

      expect(mockUpdate).toHaveBeenCalledOnce();
      expect(mockRevokeToken).toHaveBeenCalledWith("tok-1", expect.any(Number));
    });

    test("blacklists the post-refresh jti stored on the row (refresh-collapse keeps revocation correct)", async () => {
      mockSelect.mockReturnValue(buildRevokeSelectChain([
        makeSession({
          tokenId: "jti-after-refresh",
          familyId: "fam-1",
        }),
      ]));
      mockUpdate.mockReturnValue(buildUpdateChain());

      await svc.revokeSession("user-1", "sess-1");

      expect(mockRevokeToken).toHaveBeenCalledWith(
        "jti-after-refresh",
        expect.any(Number),
      );
      expect(mockRevokeRefreshFamily).toHaveBeenCalledWith(
        "fam-1",
        "session-revoked",
      );
    });

    test("skips family revocation for pre-migration rows with null familyId", async () => {
      mockSelect.mockReturnValue(buildRevokeSelectChain([makeSession()]));
      mockUpdate.mockReturnValue(buildUpdateChain());

      await svc.revokeSession("user-1", "sess-1");

      expect(mockRevokeRefreshFamily).not.toHaveBeenCalled();
    });

    test("throws NotFoundError when session does not exist", async () => {
      mockSelect.mockReturnValue(buildRevokeSelectChain([]));

      await expect(svc.revokeSession("user-1", "sess-missing")).rejects.toThrow(
        NotFoundError,
      );
    });

    test("throws NotFoundError when session is already revoked", async () => {
      const revoked = makeSession({ revokedAt: new Date("2024-01-02") });
      mockSelect.mockReturnValue(buildRevokeSelectChain([revoked]));

      await expect(svc.revokeSession("user-1", "sess-1")).rejects.toThrow(
        NotFoundError,
      );
    });

    test("does not call revokeToken when session is not found", async () => {
      mockSelect.mockReturnValue(buildRevokeSelectChain([]));

      await expect(svc.revokeSession("user-1", "sess-x")).rejects.toThrow();
      expect(mockRevokeToken).not.toHaveBeenCalled();
    });
  });
});
