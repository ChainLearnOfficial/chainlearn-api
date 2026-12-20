import { describe, it, expect, vi, beforeEach } from "vitest";

const { activeCourses, locks, mockDb } = vi.hoisted(() => {
  const enrolledCourses = new Set<string>();
  const lockChains = new Map<string, Promise<void>>();

  const tx = {
    select: vi.fn(() => {
      let table: unknown = null;
      const chain: any = {
        from: vi.fn((t: unknown) => {
          table = t;
          return chain;
        }),
        where: vi.fn(() => chain),
        for: vi.fn(() => chain),
        then: async (resolve: (v: unknown[]) => unknown) => {
          // Return course for courses table, [] for existing enrollment,
          // and active count for count() query.
          if ((table as { __name?: string })?.__name === "courses") {
            return resolve([{ id: "course-x", isActive: true, contentHash: null }]);
          }
          // Existing enrollment check uses .for("update")
          if (chain.for.mock.calls.length > 0) {
            return resolve([]);
          }
          // Count query
          return resolve([{ value: enrolledCourses.size }]);
        },
      };
      return chain;
    }),
    insert: vi.fn(() => ({
      values: vi.fn(async (val: { courseId: string }) => {
        // Yield to event loop so any unlocked concurrent call would interleave.
        await new Promise((r) => setTimeout(r, 10));
        enrolledCourses.add(val.courseId);
      }),
    })),
  };

  return {
    activeCourses: enrolledCourses,
    locks: lockChains,
    mockDb: {
      transaction: vi.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx)),
    },
  };
});

vi.mock("../../../src/config/database.js", () => ({ db: mockDb }));
vi.mock("../../../src/config/index.js", () => ({
  config: { MAX_ENROLLMENTS: 2, REDIS_URL: "redis://localhost:6379" },
}));
vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn(async (key: string, fn: () => Promise<unknown>) => {
    const prev = locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((r) => {
      release = r;
    });
    locks.set(key, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }),
}));
vi.mock("../../../src/database/schema.js", () => ({
  courses: { __name: "courses", id: "id" },
  enrollments: {
    __name: "enrollments",
    userId: "userId",
    courseId: "courseId",
    completedAt: "completedAt",
  },
  users: { __name: "users" },
  quizzes: { __name: "quizzes" },
  quizSubmissions: { __name: "quizSubmissions" },
  courseModules: { __name: "courseModules" },
  courseModuleContent: { __name: "courseModuleContent" },
  courseShares: { __name: "courseShares" },
  coursePrerequisites: { __name: "coursePrerequisites" },
  courseReviews: { __name: "courseReviews" },
  courseReports: { __name: "courseReports" },
}));
vi.mock("../../../src/modules/courses/waitlist.service.js", () => ({
  waitlistService: { removeFromWaitlist: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock("../../../src/modules/webhooks/webhook.service.js", () => ({
  dispatchWebhook: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/cache/index.js", () => ({
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
  cacheKey: vi.fn((...parts: string[]) => parts.join(":")),
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheGetOrSet: vi.fn(),
}));
vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../../src/stellar/client.js", () => ({
  getCourseContentHashFromChain: vi.fn().mockResolvedValue(null),
}));

import { courseService } from "../../../src/modules/courses/course.service.js";
import { ForbiddenError } from "../../../src/utils/errors.js";

describe("CourseService.enroll user-level MAX_ENROLLMENTS concurrency", () => {
  beforeEach(() => {
    activeCourses.clear();
    locks.clear();
    vi.clearAllMocks();
  });

  it("allows only one of two concurrent enrollments in different courses when 1 seat remains under MAX_ENROLLMENTS", async () => {
    // 1 active enrollment already exists; MAX_ENROLLMENTS is 2.
    activeCourses.add("existing-course");

    const results = await Promise.allSettled([
      courseService.enroll("user-1", "course-a"),
      courseService.enroll("user-1", "course-b"),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      ForbiddenError,
    );
    expect(activeCourses.size).toBe(2);
  });
});
