import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockDb, cacheGetMock, cacheSetMock, cacheDelMock } = vi.hoisted(() => ({
  mockDb: {
    query: { users: { findFirst: vi.fn() } },
    select: vi.fn(),
    update: vi.fn(),
  },
  cacheGetMock: vi.fn().mockResolvedValue(null),
  cacheSetMock: vi.fn().mockResolvedValue(undefined),
  cacheDelMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/config/database.js", () => ({ db: mockDb }));
vi.mock("../../../src/cache/index.js", () => ({
  cacheGet: cacheGetMock,
  cacheSet: cacheSetMock,
  cacheDel: cacheDelMock,
  cacheKey: (...parts: (string | number)[]) => parts.join(":"),
}));
vi.mock("../../../src/config/index.js", () => ({
  config: {
    AVATAR_UPLOAD_DIR: "/tmp/chainlearn-test-avatars",
    AVATAR_UPLOAD_MAX_BYTES: 1024 * 1024,
    PUBLIC_BASE_URL: "http://localhost:3000",
  },
}));
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/middleware/auth.js", () => ({
  revokeToken: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { userService } from "../../../src/modules/users/user.service.js";
import { NotFoundError, ValidationError } from "../../../src/utils/errors.js";

function makeThenableSelect(rows: unknown[]) {
  const chain: any = {};
  chain.then = (resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(rows).then(resolve, reject);
  chain.from = vi.fn().mockReturnValue(chain);
  chain.innerJoin = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockReturnValue(chain);
  chain.groupBy = vi.fn().mockReturnValue(chain);
  chain.orderBy = vi.fn().mockReturnValue(chain);
  chain.limit = vi.fn().mockReturnValue(chain);
  return chain;
}

const USER_ROW = {
  id: "user-1",
  stellarAddress: "GUSER1",
  displayName: "Alice",
  avatarUrl: null,
  background: "CS",
  learningGoal: "Learn Soroban",
  pace: "medium",
  language: "en",
  credits: 10,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

describe("UserService unit tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cacheGetMock.mockResolvedValue(null);
  });

  describe("updateProfile", () => {
    it("updates user profile and invalidates profile cache", async () => {
      const updated = { ...USER_ROW, displayName: "Alice Updated" };
      mockDb.update.mockReturnValueOnce({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([updated]),
          }),
        }),
      });

      const result = await userService.updateProfile("user-1", {
        displayName: "Alice Updated",
      });

      expect(result.displayName).toBe("Alice Updated");
      expect(cacheDelMock).toHaveBeenCalledWith("user:profile:user-1");
    });

    it("throws NotFoundError when user does not exist", async () => {
      mockDb.update.mockReturnValueOnce({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([]),
          }),
        }),
      });

      await expect(
        userService.updateProfile("missing", { displayName: "Nope" }),
      ).rejects.toThrow(NotFoundError);
    });
  });

  describe("getProgress", () => {
    it("aggregates progress metrics and caches the result", async () => {
      mockDb.query.users.findFirst.mockResolvedValueOnce(USER_ROW);
      mockDb.select
        .mockReturnValueOnce(makeThenableSelect([{ value: 3 }]))
        .mockReturnValueOnce(makeThenableSelect([{ value: 1 }]))
        .mockReturnValueOnce(makeThenableSelect([{ total: 18 }]))
        .mockReturnValueOnce(makeThenableSelect([{ value: 1 }]))
        .mockReturnValueOnce(makeThenableSelect([{ value: 2 }]));

      const progress = await userService.getProgress("user-1");

      expect(progress).toEqual({
        enrolledCourses: 3,
        completedCourses: 1,
        totalQuizScore: 18,
        credentialsEarned: 1,
        rewardsClaimed: 2,
      });
      expect(cacheSetMock).toHaveBeenCalled();
    });

    it("throws NotFoundError when user does not exist", async () => {
      mockDb.query.users.findFirst.mockResolvedValueOnce(null);

      await expect(userService.getProgress("missing")).rejects.toThrow(
        NotFoundError,
      );
    });
  });

  describe("getActivity", () => {
    it("returns paginated activity items for an existing user", async () => {
      mockDb.query.users.findFirst.mockResolvedValueOnce(USER_ROW);
      mockDb.select
        .mockReturnValueOnce(
          makeThenableSelect([
            {
              courseId: "c1",
              courseTitle: "Stellar 101",
              enrolledAt: new Date("2026-01-02T00:00:00.000Z"),
            },
          ]),
        )
        .mockReturnValueOnce(makeThenableSelect([]))
        .mockReturnValueOnce(makeThenableSelect([]));

      const result = await userService.getActivity("user-1", { limit: 10, offset: 0 });
      expect(result.activities).toHaveLength(1);
      expect(result.activities[0]?.type).toBe("enrollment");
    });

    it("throws NotFoundError when user does not exist", async () => {
      mockDb.query.users.findFirst.mockResolvedValueOnce(null);

      await expect(
        userService.getActivity("missing", { limit: 10, offset: 0 }),
      ).rejects.toThrow(NotFoundError);
    });
  });

  describe("updateAvatar", () => {
    it("writes a valid PNG avatar and updates the user record", async () => {
      mockDb.query.users.findFirst.mockResolvedValueOnce(USER_ROW);
      mockDb.update.mockReturnValueOnce({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([
              { ...USER_ROW, avatarUrl: "http://localhost:3000/uploads/avatars/a.png" },
            ]),
          }),
        }),
      });

      const result = await userService.updateAvatar("user-1", {
        buffer: Buffer.from("png-bytes"),
        mimetype: "image/png",
        size: 128,
      });

      expect(result.avatarUrl).toContain("/uploads/avatars/");
    });

    it("rejects unsupported mime types and oversized uploads with ValidationError", async () => {
      await expect(
        userService.updateAvatar("user-1", {
          buffer: Buffer.from("svg"),
          mimetype: "image/svg+xml",
          size: 100,
        }),
      ).rejects.toThrow(ValidationError);

      await expect(
        userService.updateAvatar("user-1", {
          buffer: Buffer.alloc(10),
          mimetype: "image/png",
          size: 5 * 1024 * 1024,
        }),
      ).rejects.toThrow(ValidationError);
    });
  });

  describe("exportUserData", () => {
    it("exports user profile and related records", async () => {
      mockDb.query.users.findFirst.mockResolvedValueOnce(USER_ROW);
      mockDb.select
        .mockReturnValueOnce(makeThenableSelect([]))
        .mockReturnValueOnce(makeThenableSelect([]))
        .mockReturnValueOnce(makeThenableSelect([]))
        .mockReturnValueOnce(makeThenableSelect([]))
        .mockReturnValueOnce(makeThenableSelect([]))
        .mockReturnValueOnce(makeThenableSelect([]));

      const exported = await userService.exportUserData("user-1");

      expect(exported.profile.id).toBe("user-1");
      expect(exported.enrollments).toEqual([]);
    });

    it("throws NotFoundError when user does not exist", async () => {
      mockDb.query.users.findFirst.mockResolvedValueOnce(null);

      await expect(userService.exportUserData("missing")).rejects.toThrow(
        NotFoundError,
      );
    });
  });

  describe("getLearningStats", () => {
    it("computes learning statistics and caches them", async () => {
      mockDb.query.users.findFirst.mockResolvedValueOnce(USER_ROW);
      mockDb.select
        .mockReturnValueOnce(makeThenableSelect([{ value: 2 }]))
        .mockReturnValueOnce(makeThenableSelect([{ quizCount: 4, totalScore: 32, totalQuestions: 40 }]))
        .mockReturnValueOnce(makeThenableSelect([{ value: 2 }]))
        .mockReturnValueOnce(makeThenableSelect([{ value: 30 }]))
        .mockReturnValueOnce(makeThenableSelect([]));

      const stats = await userService.getLearningStats("user-1");

      expect(stats.coursesCompleted).toBe(2);
      expect(stats.quizzesTaken).toBe(4);
      expect(stats.averageQuizScore).toBe(80);
      expect(cacheSetMock).toHaveBeenCalled();
    });

    it("throws NotFoundError when user does not exist", async () => {
      mockDb.query.users.findFirst.mockResolvedValueOnce(null);

      await expect(userService.getLearningStats("missing")).rejects.toThrow(
        NotFoundError,
      );
    });
  });

  describe("getLearningPath", () => {
    it("returns recommended next courses excluding completed and enrolled ones", async () => {
      mockDb.query.users.findFirst.mockResolvedValueOnce(USER_ROW);
      mockDb.select
        .mockReturnValueOnce(makeThenableSelect([{ courseId: "c-done" }]))
        .mockReturnValueOnce(makeThenableSelect([{ courseId: "c-active" }]))
        .mockReturnValueOnce(
          makeThenableSelect([
            { id: "c-done", title: "Done", difficulty: "beginner", isActive: true },
            { id: "c-active", title: "Active", difficulty: "beginner", isActive: true },
            { id: "c-next", title: "Next", difficulty: "intermediate", isActive: true },
          ]),
        );

      const path = await userService.getLearningPath("user-1");
      expect(path.map((p) => p.courseId)).toEqual(["c-next"]);
    });

    it("throws NotFoundError when user does not exist", async () => {
      mockDb.query.users.findFirst.mockResolvedValueOnce(null);

      await expect(userService.getLearningPath("missing")).rejects.toThrow(
        NotFoundError,
      );
    });
  });
});
