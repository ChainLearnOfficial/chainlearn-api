import { describe, it, expect, vi, beforeEach } from "vitest";

const { state, mockDb } = vi.hoisted(() => {
  const state = {
    quiz: null as Record<string, unknown> | null,
    enrollment: { userId: "user-1", courseId: "course-1" } as Record<string, unknown> | null,
    existingSubmission: null as Record<string, unknown> | null,
    insertedSubmission: false,
  };

  const makeTx = () => {
    let selectCall = 0;
    return {
      select: vi.fn(() => {
        selectCall++;
        const currentCall = selectCall;
        return {
          from: vi.fn(() => ({
            where: vi.fn(() => {
              if (currentCall === 1) {
                return Promise.resolve(state.quiz ? [state.quiz] : []);
              }
              return {
                for: vi.fn().mockResolvedValue(
                  state.existingSubmission ? [state.existingSubmission] : []
                ),
              };
            }),
          })),
        };
      }),
      query: {
        enrollments: {
          findFirst: vi.fn(() => Promise.resolve(state.enrollment)),
        },
      },
      insert: vi.fn(() => ({
        values: vi.fn(() => {
          state.insertedSubmission = true;
          return {
            returning: vi.fn().mockResolvedValue([
              {
                id: "sub-1",
                quizId: "quiz-1",
                userId: "user-1",
                score: 100,
                passed: true,
                feedback: "Well done",
                submittedAt: new Date("2026-01-01T00:00:00Z"),
              },
            ]),
          };
        }),
      })),
    };
  };

  const mockDb = {
    transaction: vi.fn(async (cb: (tx: ReturnType<typeof makeTx>) => Promise<unknown>) =>
      cb(makeTx())
    ),
    query: {
      courses: {
        findFirst: vi.fn().mockResolvedValue({ title: "Stellar 101" }),
      },
      users: {
        findFirst: vi.fn().mockResolvedValue({ stellarAddress: "GABC" }),
      },
    },
  };

  return { state, mockDb };
});

vi.mock("../../../src/config/database.js", () => ({
  db: mockDb,
}));

vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn((_key: string, fn: () => Promise<unknown>) => fn()),
}));

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/services/webhook-dispatcher.js", () => ({
  dispatchWebhook: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/utils/cache.js", () => ({
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/utils/metrics.js", () => ({
  quizSubmissionsTotal: { inc: vi.fn() },
  quizGenerationDuration: { observe: vi.fn() },
}));

vi.mock("../../../src/stellar/signatures.js", () => ({
  createQuizProof: vi.fn().mockReturnValue({ signature: "mock-sig", timestamp: 1700000000 }),
}));

import { QuizService } from "../../../src/modules/quizzes/quiz.service.js";
import { ForbiddenError } from "../../../src/utils/errors.js";

describe("QuizService.submitQuiz ownership check (#794)", () => {
  let service: QuizService;

  const baseQuiz = {
    id: "quiz-1",
    courseId: "course-1",
    archivedAt: null,
    passingScore: 70,
    questions: [
      {
        id: "q1",
        question: "2+2?",
        options: ["3", "4"],
        correctIndex: 1,
        explanation: "Basic math",
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    state.enrollment = { userId: "user-1", courseId: "course-1" };
    state.existingSubmission = null;
    state.insertedSubmission = false;
    service = new QuizService();
  });

  it("rejects submission when quiz.generatedFor belongs to another user", async () => {
    state.quiz = { ...baseQuiz, generatedFor: "user-owner" };

    await expect(
      service.submitQuiz("user-other", "quiz-1", {
        answers: [{ questionId: "q1", selectedIndex: 1 }],
      })
    ).rejects.toThrow(ForbiddenError);

    expect(state.insertedSubmission).toBe(false);
  });

  it("allows submission when quiz.generatedFor matches the caller", async () => {
    state.quiz = { ...baseQuiz, generatedFor: "user-1" };

    const result = await service.submitQuiz("user-1", "quiz-1", {
      answers: [{ questionId: "q1", selectedIndex: 1 }],
    });

    expect(result.passed).toBe(true);
    expect(result.score).toBe(1);
    expect(state.insertedSubmission).toBe(true);
  });

  it("allows any enrolled user to submit course-wide quizzes with generatedFor: null", async () => {
    state.quiz = { ...baseQuiz, generatedFor: null };

    const result = await service.submitQuiz("user-other", "quiz-1", {
      answers: [{ questionId: "q1", selectedIndex: 1 }],
    });

    expect(result.passed).toBe(true);
    expect(state.insertedSubmission).toBe(true);
  });
});
