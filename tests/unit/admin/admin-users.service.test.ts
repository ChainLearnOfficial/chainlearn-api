import { describe, it, expect, vi, beforeEach } from "vitest";

const { ilikeCalls, mockTx, mockDb } = vi.hoisted(() => {
  const ilikeArgs: Array<{ col: unknown; pattern: string }> = [];
  const tx = {
    execute: vi.fn().mockResolvedValue(undefined),
    select: vi.fn(),
    update: vi.fn(),
  };
  return {
    ilikeCalls: ilikeArgs,
    mockTx: tx,
    mockDb: {
      transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      select: vi.fn(),
      query: { users: { findFirst: vi.fn() } },
    },
  };
});

vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  return {
    ...actual,
    ilike: vi.fn((col: unknown, pattern: string) => {
      ilikeCalls.push({ col, pattern });
      return actual.ilike(col as any, pattern);
    }),
  };
});

vi.mock("../../../src/config/database.js", () => ({ db: mockDb }));
vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../../../src/cache/index.js", () => ({
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
  cacheKey: vi.fn((...parts: string[]) => parts.join(":")),
  cacheKeyPattern: vi.fn((...parts: string[]) => parts.join(":")),
}));

import { adminUsersService } from "../../../src/modules/admin/admin-users.service.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../../../src/utils/errors.js";

function makeSelectChain(rows: unknown[]) {
  const chain: any = {};
  chain.then = (resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(rows).then(resolve, reject);
  chain.from = vi.fn().mockReturnValue(chain);
  chain.leftJoin = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockReturnValue(chain);
  chain.orderBy = vi.fn().mockReturnValue(chain);
  chain.limit = vi.fn().mockReturnValue(chain);
  chain.offset = vi.fn().mockReturnValue(chain);
  return chain;
}

describe("AdminUsersService unit tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ilikeCalls.length = 0;
  });

  describe("listUsers", () => {
    it("escapes LIKE wildcard characters (% and _) in search input", async () => {
      mockDb.select
        .mockReturnValueOnce(makeSelectChain([{ value: 1 }]))
        .mockReturnValueOnce(
          makeSelectChain([
            {
              id: "u1",
              stellarAddress: "G1",
              displayName: "100%_real",
              isAdmin: false,
              credits: 0,
              createdAt: new Date("2026-01-01T00:00:00.000Z"),
              deletedAt: null,
            },
          ]),
        );

      const res = await adminUsersService.listUsers({
        page: 1,
        limit: 20,
        search: "100%_real",
      });

      expect(res.total).toBe(1);
      expect(res.users).toHaveLength(1);
      expect(ilikeCalls.some((c) => c.pattern === "%100\\%\\_real%")).toBe(true);
    });

    it("handles page 1, empty page, and out-of-range offset pagination", async () => {
      const pageChain = makeSelectChain([]);
      mockDb.select
        .mockReturnValueOnce(makeSelectChain([{ value: 2 }]))
        .mockReturnValueOnce(pageChain);

      const res = await adminUsersService.listUsers({ page: 5, limit: 10 });

      expect(res.total).toBe(2);
      expect(res.users).toEqual([]);
      expect(pageChain.offset).toHaveBeenCalledWith(40);
    });
  });

  describe("banUser", () => {
    it("bans an active user on first ban", async () => {
      const now = new Date("2026-02-01T00:00:00.000Z");
      mockTx.select.mockReturnValueOnce(
        makeSelectChain([{ id: "target-1", isAdmin: false, bannedAt: null }]),
      );
      mockTx.update.mockReturnValueOnce({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([{ bannedAt: now }]),
          }),
        }),
      });

      const res = await adminUsersService.banUser("target-1", "spam", "admin-1");
      expect(res.bannedAt).toEqual(now);
    });

    it("throws ConflictError when user is already banned", async () => {
      mockTx.select.mockReturnValueOnce(
        makeSelectChain([{ id: "target-1", isAdmin: false, bannedAt: new Date() }]),
      );

      await expect(
        adminUsersService.banUser("target-1", "spam", "admin-1"),
      ).rejects.toThrow(ConflictError);
    });

    it("throws ForbiddenError when admin tries to ban themselves", async () => {
      await expect(
        adminUsersService.banUser("admin-1", "oops", "admin-1"),
      ).rejects.toThrow(ForbiddenError);
    });
  });

  describe("getUserActivity", () => {
    it("returns aggregated activities sorted newest first for populated history", async () => {
      mockDb.query.users.findFirst.mockResolvedValueOnce({ id: "u1" });
      mockDb.select
        .mockReturnValueOnce(
          makeSelectChain([
            {
              courseId: "c1",
              courseTitle: "Stellar 101",
              enrolledAt: new Date("2026-01-01T00:00:00.000Z"),
              completedAt: null,
            },
          ]),
        )
        .mockReturnValueOnce(
          makeSelectChain([
            {
              courseId: "sub-1",
              score: 9,
              rewardClaimed: true,
              submittedAt: new Date("2026-01-03T00:00:00.000Z"),
            },
          ]),
        )
        .mockReturnValueOnce(
          makeSelectChain([
            {
              courseId: "c1",
              courseTitle: "Stellar 101",
              score: 9,
              mintedAt: new Date("2026-01-02T00:00:00.000Z"),
            },
          ]),
        );

      const activities = await adminUsersService.getUserActivity("u1");

      expect(activities).toHaveLength(3);
      expect(activities[0]?.timestamp.toISOString()).toBe("2026-01-03T00:00:00.000Z");
    });

    it("returns empty array when user has no activity", async () => {
      mockDb.query.users.findFirst.mockResolvedValueOnce({ id: "u1" });
      mockDb.select
        .mockReturnValueOnce(makeSelectChain([]))
        .mockReturnValueOnce(makeSelectChain([]))
        .mockReturnValueOnce(makeSelectChain([]));

      const activities = await adminUsersService.getUserActivity("u1");
      expect(activities).toEqual([]);
    });

    it("throws NotFoundError when user does not exist", async () => {
      mockDb.query.users.findFirst.mockResolvedValueOnce(null);

      await expect(adminUsersService.getUserActivity("missing")).rejects.toThrow(
        NotFoundError,
      );
    });
  });
});
