import { describe, it, expect, vi, beforeEach } from "vitest";

const { selectCourseMock } = vi.hoisted(() => ({
  selectCourseMock: vi.fn(),
}));

vi.mock("../../../src/config/database.js", () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: selectCourseMock,
      })),
    })),
    query: {
      enrollments: { findFirst: vi.fn().mockResolvedValue(null) },
      enrollmentWaitlist: { findFirst: vi.fn().mockResolvedValue(null) },
    },
  },
}));
vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn(async (_k: string, fn: () => Promise<unknown>) => fn()),
}));
vi.mock("../../../src/audit/index.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { waitlistController } from "../../../src/modules/courses/waitlist.controller.js";
import { waitlistService } from "../../../src/modules/courses/waitlist.service.js";
import { NotFoundError, ValidationError } from "../../../src/utils/errors.js";

describe("Waitlist param handling and course validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses :id URL param for joinWaitlist and rejects mismatched body courseId", async () => {
    const joinSpy = vi
      .spyOn(waitlistService, "joinWaitlist")
      .mockResolvedValueOnce({ success: true, position: 1, message: "ok" });
    const reply: any = { status: vi.fn().mockReturnThis(), send: vi.fn() };

    await waitlistController.joinWaitlist(
      {
        params: { id: "course-a" },
        body: undefined,
        authUser: { id: "user-1" },
      } as any,
      reply,
    );
    expect(joinSpy).toHaveBeenCalledWith("user-1", "course-a");

    await expect(
      waitlistController.joinWaitlist(
        {
          params: { id: "course-a" },
          body: { courseId: "course-b" },
          authUser: { id: "user-1" },
        } as any,
        reply,
      ),
    ).rejects.toThrow(ValidationError);
  });

  it("allows DELETE leaveWaitlist without a request body using :id param", async () => {
    const leaveSpy = vi
      .spyOn(waitlistService, "leaveWaitlist")
      .mockResolvedValueOnce({ success: true, message: "Left waitlist successfully" });
    const reply: any = { send: vi.fn() };

    await waitlistController.leaveWaitlist(
      {
        params: { id: "course-a" },
        body: undefined,
        authUser: { id: "user-1" },
      } as any,
      reply,
    );
    expect(leaveSpy).toHaveBeenCalledWith("user-1", "course-a");
  });

  it("rejects joining waitlist of an inactive course", async () => {
    selectCourseMock.mockResolvedValueOnce([{ id: "course-inactive", isActive: false }]);

    await expect(
      waitlistService.joinWaitlist("user-1", "course-inactive"),
    ).rejects.toThrow(NotFoundError);
  });

  it("throws NotFoundError from getWaitlistStatus when course does not exist", async () => {
    selectCourseMock.mockResolvedValueOnce([]);

    await expect(
      waitlistService.getWaitlistStatus("user-1", "nonexistent-course"),
    ).rejects.toThrow(NotFoundError);
  });
});
