import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── db mock ───────────────────────────────────────────────────────────────────

const mockDeleteChain = {
  where: vi.fn(),
  returning: vi.fn(),
};

const mockDb = { delete: vi.fn(() => mockDeleteChain) };

vi.mock("../../../src/config/database.js", () => ({ db: mockDb }));
vi.mock("../../../src/database/schema.js", () => ({
  sessions: { lastActive: "lastActive", id: "id" },
}));
vi.mock("../../../src/config/redis.js", () => ({
  redis: { get: vi.fn(), setex: vi.fn() },
}));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn() },
}));

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
vi.mock("../../../src/modules/auth/session.service.js", () => ({
  SESSION_TTL_MS,
}));

const { cleanupExpiredSessions, startSessionCleanup, stopSessionCleanup } =
  await import("../../../src/jobs/cleanup-sessions.js");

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
