import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

// ── mocks (schema/session.service stay real so the TTL is exercised) ────────

const mockDeleteChain = {
  where: vi.fn(),
  returning: vi.fn(),
};

const mockDb = { delete: vi.fn(() => mockDeleteChain) };

vi.mock("../../../src/config/database.js", () => ({ db: mockDb }));
vi.mock("../../../src/config/redis.js", () => ({
  redis: { get: vi.fn(), setex: vi.fn() },
}));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

const { cleanupExpiredSessions, startSessionCleanup, stopSessionCleanup } =
  await import("../../../src/jobs/cleanup-sessions.js");

const { SESSION_TTL_MS } =
  await import("../../../src/modules/auth/session.service.js");

// ── helpers ─────────────────────────────────────────────────────────────────

/** Renders the predicate drizzle passed to where() into inspectable SQL. */
function renderPredicate(predicate: unknown): { sql: string; params: unknown[] } {
  return new PgDialect().sqlToQuery(predicate as SQL);
}

// ── tests ─────────────────────────────────────────────────────────────────────

describe("cleanupExpiredSessions() (#818)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeleteChain.where.mockReturnValue(mockDeleteChain);
  });

  it("deletes sessions older than the token TTL and returns the count", async () => {
    mockDeleteChain.returning.mockResolvedValue([{ id: "a" }, { id: "b" }]);

    const deleted = await cleanupExpiredSessions();

    expect(deleted).toBe(2);
    expect(mockDb.delete).toHaveBeenCalledOnce();
    expect(mockDeleteChain.where).toHaveBeenCalledOnce();
    expect(mockDeleteChain.returning).toHaveBeenCalledOnce();
  });

  it("targets only rows whose lastActive precedes the TTL cutoff", async () => {
    mockDeleteChain.returning.mockResolvedValue([]);

    const before = Date.now();
    await cleanupExpiredSessions();
    const after = Date.now();

    // Render the real drizzle predicate to SQL so the pruning window is
    // pinned: a job deleting every session row unconditionally (or one that
    // drops live sessions by widening the cutoff) must fail here.
    const [predicate] = mockDeleteChain.where.mock.calls[0];
    const { sql, params } = renderPredicate(predicate);

    expect(sql).toContain('"sessions"."last_active" < $');
    expect(sql).not.toContain('"sessions"."last_active" > $');

    const cutoffParam = params[0] as string | Date;
    const cutoff = cutoffParam instanceof Date
      ? cutoffParam.getTime()
      : new Date(cutoffParam).getTime();
    expect(cutoff).toBeGreaterThanOrEqual(before - SESSION_TTL_MS);
    expect(cutoff).toBeLessThanOrEqual(after - SESSION_TTL_MS);
    expect(SESSION_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("returns 0 when no sessions are past the TTL", async () => {
    mockDeleteChain.returning.mockResolvedValue([]);

    const deleted = await cleanupExpiredSessions();

    expect(deleted).toBe(0);
  });

  it("propagates database errors", async () => {
    mockDeleteChain.returning.mockRejectedValue(new Error("DB error"));

    await expect(cleanupExpiredSessions()).rejects.toThrow("DB error");
  });
});

describe("startSessionCleanup / stopSessionCleanup", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockDeleteChain.where.mockReturnValue(mockDeleteChain);
    mockDeleteChain.returning.mockResolvedValue([]);
  });

  afterEach(() => {
    stopSessionCleanup();
    vi.useRealTimers();
  });

  it("schedules cleanup on an interval and can be stopped", async () => {
    startSessionCleanup();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000); // advance 1 hour

    expect(mockDb.delete).toHaveBeenCalled();

    stopSessionCleanup();
    const callsAfterStop = mockDb.delete.mock.calls.length;

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);

    expect(mockDb.delete.mock.calls.length).toBe(callsAfterStop);
  });
});
