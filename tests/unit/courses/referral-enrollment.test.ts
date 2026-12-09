import { describe, it, expect, vi, beforeEach } from "vitest";

const { state, mockDb, mockAuditLog } = vi.hoisted(() => {
  const state = {
    shareUpdateCalled: false,
    enrollmentInserted: false,
  };

  const mockAuditLog = vi.fn().mockResolvedValue(undefined);

  const mockDb = {
    transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      let selectIdx = 0;
      return cb({
        select: vi.fn(() => {
          selectIdx++;
          const idx = selectIdx;
          return {
            from: vi.fn(() => ({
              where: vi.fn(() => {
                if (idx === 1) {
                  return Promise.resolve([
                    { id: "course-1", isActive: true, contentHash: null },
                  ]);
                }
                if (idx === 2) {
                  return { for: vi.fn().mockResolvedValue([]) };
                }
                return Promise.resolve([{ value: 0 }]);
              }),
            })),
          };
        }),
        insert: vi.fn(() => ({
          values: vi.fn(() => {
            state.enrollmentInserted = true;
            return Promise.resolve(undefined);
          }),
        })),
      });
    }),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(() => ({
          returning: vi.fn(() => {
            state.shareUpdateCalled = true;
            return Promise.resolve([{ userId: "referrer-1" }]);
          }),
        })),
      })),
    })),
  };

  return { state, mockDb, mockAuditLog };
});

vi.mock("../../../src/config/database.js", () => ({ db: mockDb }));
vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn((_k: string, fn: () => Promise<unknown>) => fn()),
}));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../../src/audit/index.js", () => ({
  auditLog: mockAuditLog,
}));
vi.mock("../../../src/services/webhook-dispatcher.js", () => ({
  dispatchWebhook: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/utils/cache.js", () => ({
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
  cacheKey: vi.fn((...parts: string[]) => parts.join(":")),
  cacheKeyPattern: vi.fn((...parts: string[]) => parts.join(":")),
}));
vi.mock("../../../src/modules/courses/waitlist.service.js", () => ({
  waitlistService: { removeFromWaitlist: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock("../../../src/stellar/progress.js", () => ({
  getOnChainContentHash: vi.fn().mockResolvedValue(null),
}));

import { CourseService } from "../../../src/modules/courses/course.service.js";
import { CourseController } from "../../../src/modules/courses/course.controller.js";
import * as courseServiceModule from "../../../src/modules/courses/course.service.js";

describe("Referral enrollment tracking (#833)", () => {
  let service: CourseService;

  beforeEach(() => {
    vi.clearAllMocks();
    state.shareUpdateCalled = false;
    state.enrollmentInserted = false;
    service = new CourseService();
  });

  it("records referral attribution via trackReferralEnrollment when ref is provided", async () => {
    await service.enroll("enrollee-1", "course-1", "REF1234567");

    expect(state.enrollmentInserted).toBe(true);
    expect(state.shareUpdateCalled).toBe(true);
    expect(mockDb.update).toHaveBeenCalledTimes(1);
    expect(mockAuditLog).toHaveBeenCalledWith("course.referral_enrolled", {
      userId: "enrollee-1",
      courseId: "course-1",
    });
  });

  it("skips referral tracking when no ref query parameter is provided", async () => {
    await service.enroll("enrollee-1", "course-1");

    expect(state.enrollmentInserted).toBe(true);
    expect(state.shareUpdateCalled).toBe(false);
    expect(mockDb.update).not.toHaveBeenCalled();
    expect(mockAuditLog).not.toHaveBeenCalledWith(
      "course.referral_enrolled",
      expect.anything(),
    );
  });

  it("CourseController.enroll forwards request.query.ref to courseService.enroll", async () => {
    const enrollSpy = vi
      .spyOn(courseServiceModule.courseService, "enroll")
      .mockResolvedValueOnce({ contentHashMismatch: false });
    const controller = new CourseController();

    const reply = {
      header: vi.fn(),
      status: vi.fn().mockReturnThis(),
      send: vi.fn(),
    };

    await controller.enroll(
      {
        params: { id: "course-1" },
        query: { ref: "ABC12345" },
        authUser: { id: "enrollee-1" },
      } as never,
      reply as never,
    );

    expect(enrollSpy).toHaveBeenCalledWith("enrollee-1", "course-1", "ABC12345");
    expect(reply.status).toHaveBeenCalledWith(201);
    enrollSpy.mockRestore();
  });
});
