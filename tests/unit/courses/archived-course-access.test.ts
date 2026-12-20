import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../src/config/database.js", () => {
  const mockDb = {
    select: vi.fn(),
    query: {
      courses: { findFirst: vi.fn() },
      enrollments: { findFirst: vi.fn() },
    },
  };
  return { db: mockDb };
});

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn(async (_key: string, fn: () => Promise<unknown>) => fn()),
}));

vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/cache/index.js", () => ({
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
  cacheKey: (...parts: (string | number)[]) => parts.join(":"),
  cacheKeyPattern: (...parts: (string | number)[]) => `${parts.join(":")}:*`,
}));

vi.mock("../../../src/config/index.js", () => ({
  config: { MAX_ENROLLMENTS: 10 },
}));

import { db } from "../../../src/config/database.js";
import { courseService } from "../../../src/modules/courses/course.service.js";
import { NotFoundError } from "../../../src/utils/errors.js";

const mockDb = vi.mocked(db);

function selectOrderByChain(result: unknown[]) {
  const chain: Record<string, unknown> = {};
  chain.from = vi.fn().mockReturnValue(chain);
  chain.innerJoin = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockReturnValue(chain);
  chain.groupBy = vi.fn().mockReturnValue(chain);
  chain.orderBy = vi.fn().mockResolvedValue(result);
  return chain;
}

function selectWhereChain(result: unknown[]) {
  const chain: Record<string, unknown> = {};
  chain.from = vi.fn().mockReturnValue(chain);
  chain.innerJoin = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockResolvedValue(result);
  return chain;
}

describe("Archived course access for enrolled learners", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const archivedCourse = {
    id: "course-arch",
    title: "Archived Course",
    description: "Archived",
    difficulty: "beginner",
    modules: [{ id: "mod-1", title: "Module 1", description: "", order: 0 }],
    isActive: false,
    archivedAt: new Date("2026-01-01T00:00:00.000Z"),
  };

  const enrollment = {
    id: "enroll-1",
    userId: "user-1",
    courseId: "course-arch",
    enrolledAt: new Date("2026-01-01T00:00:00.000Z"),
    completedAt: null,
  };

  it("allows an enrolled user to read getCourseModules on an archived course", async () => {
    mockDb.query.courses.findFirst.mockResolvedValueOnce(archivedCourse as never);
    mockDb.query.enrollments.findFirst.mockResolvedValueOnce(enrollment as never);
    mockDb.select
      .mockReturnValueOnce(selectOrderByChain([]) as never)
      .mockReturnValueOnce(selectWhereChain([]) as never);

    const modules = await courseService.getCourseModules("user-1", "course-arch");
    expect(modules).toHaveLength(1);
    expect(modules[0]?.id).toBe("mod-1");
  });

  it("allows an enrolled user to read getEnrollmentStatus, getCourseProgress, and getQuizAttempts on an archived course", async () => {
    // getEnrollmentStatus
    mockDb.query.courses.findFirst.mockResolvedValueOnce(archivedCourse as never);
    mockDb.query.enrollments.findFirst.mockResolvedValueOnce(enrollment as never);
    mockDb.select
      .mockReturnValueOnce(selectWhereChain([]) as never)
      .mockReturnValueOnce(selectWhereChain([{ quizCount: 0, averageScore: null }]) as never);

    const status = await courseService.getEnrollmentStatus("user-1", "course-arch");
    expect(status.isEnrolled).toBe(true);

    // getCourseProgress
    mockDb.query.courses.findFirst.mockResolvedValueOnce(archivedCourse as never);
    mockDb.query.enrollments.findFirst.mockResolvedValueOnce(enrollment as never);
    mockDb.select
      .mockReturnValueOnce(selectWhereChain([]) as never)
      .mockReturnValueOnce(selectWhereChain([{ quizCount: 0, averageScore: null }]) as never);

    const progress = await courseService.getCourseProgress("user-1", "course-arch");
    expect(progress.courseId).toBe("course-arch");
    expect(progress.totalModules).toBe(1);

    // getQuizAttempts
    mockDb.query.courses.findFirst.mockResolvedValueOnce(archivedCourse as never);
    mockDb.query.enrollments.findFirst.mockResolvedValueOnce(enrollment as never);
    mockDb.select.mockReturnValueOnce(selectOrderByChain([]) as never);

    const attempts = await courseService.getQuizAttempts("user-1", "course-arch", "mod-1");
    expect(attempts.attempts).toEqual([]);
  });

  it("throws NotFoundError for non-enrolled users on an archived course", async () => {
    for (const call of [
      () => courseService.getCourseModules("stranger", "course-arch"),
      () => courseService.getEnrollmentStatus("stranger", "course-arch"),
      () => courseService.getCourseProgress("stranger", "course-arch"),
      () => courseService.getQuizAttempts("stranger", "course-arch", "mod-1"),
    ]) {
      mockDb.query.courses.findFirst.mockResolvedValueOnce(archivedCourse as never);
      mockDb.query.enrollments.findFirst.mockResolvedValueOnce(undefined as never);
      await expect(call()).rejects.toThrow(NotFoundError);
    }
  });

  it("throws NotFoundError when the course does not exist", async () => {
    for (const call of [
      () => courseService.getCourseModules("user-1", "missing"),
      () => courseService.getEnrollmentStatus("user-1", "missing"),
      () => courseService.getCourseProgress("user-1", "missing"),
      () => courseService.getQuizAttempts("user-1", "missing", "mod-1"),
    ]) {
      mockDb.query.courses.findFirst.mockResolvedValueOnce(undefined as never);
      await expect(call()).rejects.toThrow(NotFoundError);
    }
  });
});
