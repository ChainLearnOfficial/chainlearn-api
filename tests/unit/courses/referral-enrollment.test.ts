import { describe, it, expect, vi, beforeEach } from "vitest";

const { updateWhereMock, mockDb } = vi.hoisted(() => {
  const returning = vi.fn().mockResolvedValue([{ userId: "referrer-1" }]);
  const where = vi.fn(() => ({ returning }));
  const set = vi.fn(() => ({ where }));
  const update = vi.fn(() => ({ set }));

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
          if ((table as { __name?: string })?.__name === "courses") {
            return resolve([{ id: "course-1", isActive: true, contentHash: null }]);
          }
          if (chain.for.mock.calls.length > 0) {
            return resolve([]);
          }
          return resolve([{ value: 0 }]);
        },
      };
      return chain;
    }),
    insert: vi.fn(() => ({
      values: vi.fn().mockResolvedValue(undefined),
    })),
  };

  return {
    updateWhereMock: update,
    mockDb: {
      transaction: vi.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx)),
      update,
    },
  };
});

vi.mock("../../../src/config/database.js", () => ({ db: mockDb }));
vi.mock("../../../src/config/index.js", () => ({
  config: { MAX_ENROLLMENTS: 5, REDIS_URL: "redis://localhost:6379" },
}));
vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn(async (_key: string, fn: () => Promise<unknown>) => fn()),
}));
vi.mock("../../../src/database/schema.js", () => ({
  courses: { __name: "courses", id: "id" },
  enrollments: {
    __name: "enrollments",
    userId: "userId",
    courseId: "courseId",
    completedAt: "completedAt",
  },
  courseShares: {
    __name: "course_shares",
    referralCode: "referralCode",
    courseId: "courseId",
    userId: "userId",
    enrollmentCount: "enrollmentCount",
  },
  users: { __name: "users" },
  quizzes: { __name: "quizzes" },
  quizSubmissions: { __name: "quizSubmissions" },
  courseModules: { __name: "courseModules" },
  courseModuleContent: { __name: "courseModuleContent" },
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
import { courseController } from "../../../src/modules/courses/course.controller.js";
import { auditLog } from "../../../src/audit/index.js";

describe("Referral ?ref= enrollment tracking", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("increments courseShares.enrollmentCount and logs audit when referralCode is provided", async () => {
    await courseService.enroll("user-1", "course-1", "REF123");

    expect(updateWhereMock).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith("course.referral_enrolled", {
      userId: "user-1",
      courseId: "course-1",
    });
  });

  it("does not touch courseShares when no referralCode is provided", async () => {
    await courseService.enroll("user-1", "course-1");

    expect(updateWhereMock).not.toHaveBeenCalled();
  });

  it("forwards request.query.ref from CourseController.enroll", async () => {
    const spy = vi
      .spyOn(courseService, "enroll")
      .mockResolvedValueOnce({ contentHashMismatch: false });
    const reply: any = {
      header: vi.fn().mockReturnThis(),
      status: vi.fn().mockReturnThis(),
      send: vi.fn(),
    };

    await courseController.enroll(
      {
        params: { id: "course-1" },
        query: { ref: "SHARE99" },
        authUser: { id: "user-1" },
      } as any,
      reply,
    );

    expect(spy).toHaveBeenCalledWith("user-1", "course-1", "SHARE99");
    expect(reply.status).toHaveBeenCalledWith(201);
  });
});
