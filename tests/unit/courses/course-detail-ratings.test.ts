import { describe, it, expect, vi, beforeEach } from "vitest";

const { findCourseMock, enrolledCountRef, reviewRowRef } = vi.hoisted(() => ({
  findCourseMock: vi.fn(),
  enrolledCountRef: { value: 3 },
  reviewRowRef: { average: "4.50" as string | null, total: 2 },
}));

vi.mock("../../../src/config/database.js", () => ({
  db: {
    query: {
      courses: { findFirst: findCourseMock },
    },
    select: vi.fn(() => {
      let table: unknown = null;
      const chain: any = {
        from: vi.fn((t: unknown) => {
          table = t;
          return chain;
        }),
        where: vi.fn(async () => {
          if ((table as { __name?: string })?.__name === "courseReviews") {
            return [{ average: reviewRowRef.average, total: reviewRowRef.total }];
          }
          return [{ value: enrolledCountRef.value }];
        }),
      };
      return chain;
    }),
  },
}));
vi.mock("../../../src/database/schema.js", () => ({
  courses: { __name: "courses", id: "id" },
  enrollments: { __name: "enrollments", courseId: "courseId" },
  courseReviews: { __name: "courseReviews", courseId: "courseId", rating: "rating" },
  quizzes: { __name: "quizzes", courseId: "courseId", moduleId: "moduleId" },
  quizSubmissions: { __name: "quizSubmissions" },
  users: { __name: "users" },
  courseModules: { __name: "courseModules" },
  courseModuleContent: { __name: "courseModuleContent" },
  courseShares: { __name: "courseShares" },
  coursePrerequisites: { __name: "coursePrerequisites" },
  courseReports: { __name: "courseReports" },
}));
vi.mock("../../../src/cache/index.js", () => ({
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheKey: vi.fn((...parts: string[]) => parts.join(":")),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
  cacheGetOrSet: vi.fn(),
}));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../../src/audit/index.js", () => ({ auditLog: vi.fn() }));

import { courseService } from "../../../src/modules/courses/course.service.js";

describe("CourseService.getCourseDetail review stats", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findCourseMock.mockResolvedValue({
      id: "course-1",
      title: "Stellar 101",
      description: "Desc",
      difficulty: "beginner",
      isActive: true,
      contentHash: null,
      courseModules: [{ id: "m1", title: "M1" }],
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });
  });

  it("populates real averageRating and reviewCount from getReviewStats", async () => {
    reviewRowRef.average = "4.5";
    reviewRowRef.total = 4;

    const detail = await courseService.getCourseDetail("course-1");

    expect(detail.averageRating).toBe(4.5);
    expect(detail.reviewCount).toBe(4);
  });

  it("returns null averageRating and 0 reviewCount when a course has no reviews", async () => {
    reviewRowRef.average = null;
    reviewRowRef.total = 0;

    const detail = await courseService.getCourseDetail("course-1");

    expect(detail.averageRating).toBeNull();
    expect(detail.reviewCount).toBe(0);
  });
});
