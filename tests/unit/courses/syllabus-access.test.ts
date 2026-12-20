import { describe, it, expect, vi, beforeEach } from "vitest";

const { findCourseMock, findEnrollmentMock, selectQuizzesMock } = vi.hoisted(() => ({
  findCourseMock: vi.fn(),
  findEnrollmentMock: vi.fn(),
  selectQuizzesMock: vi.fn(),
}));

vi.mock("../../../src/config/database.js", () => ({
  db: {
    query: {
      courses: { findFirst: findCourseMock },
      enrollments: { findFirst: findEnrollmentMock },
    },
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: selectQuizzesMock,
      })),
    })),
  },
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
vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn(),
}));

import { courseService } from "../../../src/modules/courses/course.service.js";

describe("CourseService.getSyllabus enrollment gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findCourseMock.mockResolvedValue({
      id: "course-1",
      title: "Stellar 101",
      isActive: true,
      courseModules: [
        { id: "m1", title: "Module 1", description: "Intro", estimatedDurationMinutes: 30 },
      ],
    });
    selectQuizzesMock.mockResolvedValue([
      {
        moduleId: "m1",
        questions: [{ prompt: "SECRET_QUIZ_PROMPT_1" }],
      },
    ]);
  });

  it("omits quiz-prompt learningObjectives for anonymous callers", async () => {
    const syllabus = await courseService.getSyllabus("course-1");

    expect(syllabus.modules[0]?.learningObjectives).toEqual([]);
    expect(selectQuizzesMock).not.toHaveBeenCalled();
  });

  it("omits quiz-prompt learningObjectives for authenticated non-enrolled callers", async () => {
    findEnrollmentMock.mockResolvedValueOnce(null);

    const syllabus = await courseService.getSyllabus("course-1", "non-enrolled-user");

    expect(syllabus.modules[0]?.learningObjectives).toEqual([]);
    expect(selectQuizzesMock).not.toHaveBeenCalled();
  });

  it("includes quiz-prompt learningObjectives for enrolled learners", async () => {
    findEnrollmentMock.mockResolvedValueOnce({ id: "enroll-1" });

    const syllabus = await courseService.getSyllabus("course-1", "enrolled-user");

    expect(syllabus.modules[0]?.learningObjectives).toEqual(["SECRET_QUIZ_PROMPT_1"]);
  });
});
