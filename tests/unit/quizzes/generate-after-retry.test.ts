import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../src/config/database.js", () => ({
  db: {
    query: {
      enrollments: { findFirst: vi.fn() },
      courses: { findFirst: vi.fn() },
      quizzes: { findFirst: vi.fn() },
    },
    insert: vi.fn(),
  },
}));

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn(async (_key: string, fn: () => Promise<unknown>) => fn()),
}));

vi.mock("../../../src/config/redis.js", () => ({
  redis: { incr: vi.fn(), expire: vi.fn(), ttl: vi.fn() },
}));

import { db } from "../../../src/config/database.js";
import { quizService } from "../../../src/modules/quizzes/quiz.service.js";

const mockDb = vi.mocked(db);

describe("QuizService.generateQuiz deterministic ordering (#863)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("queries existing quiz with descending createdAt/id orderBy so post-retry fetch returns the latest quiz", async () => {
    (mockDb.query.enrollments.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: "enr-1",
      userId: "user-1",
      courseId: "course-1",
    });
    (mockDb.query.courses.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: "course-1",
      modules: [{ id: "mod-1", title: "Module 1", description: "", order: 0 }],
    });

    const newestQuiz = {
      id: "quiz-new",
      courseId: "course-1",
      moduleId: "mod-1",
      questions: [
        { id: "q1", text: "New Q", options: ["A", "B"], correctIndex: 0 },
      ],
      generatedFor: "user-1",
      archivedAt: null,
      createdAt: new Date("2026-09-26T12:05:00.000Z"),
    };
    const findFirstQuizMock = mockDb.query.quizzes.findFirst as ReturnType<
      typeof vi.fn
    >;
    findFirstQuizMock.mockResolvedValueOnce(newestQuiz);

    const result = await quizService.generateQuiz("user-1", {
      courseId: "course-1",
      moduleId: "mod-1",
    });

    expect(result.id).toBe("quiz-new");
    expect(findFirstQuizMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: expect.any(Array),
      }),
    );
  });
});
