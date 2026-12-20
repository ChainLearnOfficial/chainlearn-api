import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../src/config/database.js", () => ({
  db: {
    select: vi.fn(),
    update: vi.fn(),
    query: {},
    transaction: vi.fn(),
  },
}));

vi.mock("../../../src/cache/index.js", () => ({
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
  cacheKey: (...parts: (string | number)[]) => parts.join(":"),
  cacheKeyPattern: (...parts: (string | number)[]) => `${parts.join(":")}:*`,
}));

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn(async (_key: string, fn: () => Promise<unknown>) => fn()),
}));

vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

import { cacheDel, cacheInvalidatePattern } from "../../../src/cache/index.js";
import { quizService } from "../../../src/modules/quizzes/quiz.service.js";

const mockCacheDel = vi.mocked(cacheDel);
const mockCacheInvalidatePattern = vi.mocked(cacheInvalidatePattern);

describe("QuizService cache invalidation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("invalidateUserCourseProgressCaches clears modules, course-progress, enrollment-status, quiz-attempts, and me-course-progress", async () => {
    const internal = quizService as unknown as {
      invalidateUserCourseProgressCaches: (
        userId: string,
        courseId: string,
        moduleId: string,
      ) => Promise<void>;
    };

    await internal.invalidateUserCourseProgressCaches(
      "user-1",
      "course-1",
      "mod-1",
    );

    expect(mockCacheDel).toHaveBeenCalledWith("user:modules:user-1:course-1");
    expect(mockCacheDel).toHaveBeenCalledWith(
      "user:course-progress:user-1:course-1",
    );
    expect(mockCacheDel).toHaveBeenCalledWith(
      "user:enrollment-status:user-1:course-1",
    );
    expect(mockCacheDel).toHaveBeenCalledWith(
      "user:quiz-attempts:user-1:course-1:mod-1",
    );
    expect(mockCacheDel).toHaveBeenCalledWith(
      "user:me-course-progress:user-1:course-1",
    );
  });

  it("invalidateQuizCaches clears user:course-progress alongside user:enrollment-status", async () => {
    const internal = quizService as unknown as {
      invalidateQuizCaches: (courseId: string) => Promise<void>;
    };

    await internal.invalidateQuizCaches("course-1");

    expect(mockCacheInvalidatePattern).toHaveBeenCalledWith(
      "user:enrollment-status:*",
    );
    expect(mockCacheInvalidatePattern).toHaveBeenCalledWith(
      "user:course-progress:*",
    );
    expect(mockCacheDel).toHaveBeenCalledWith("courses:detail:course-1");
  });
});
