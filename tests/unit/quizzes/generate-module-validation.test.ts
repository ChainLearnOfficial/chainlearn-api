/**
 * #804: generateQuiz / retryQuiz must only accept a moduleId that belongs to
 * the course, and the generation schemas must cap moduleId at the
 * quizzes.module_id column width (varchar(100)).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../src/config/database.js", () => ({
  db: {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    query: {
      enrollments: { findFirst: vi.fn() },
      courses: { findFirst: vi.fn() },
      quizzes: { findFirst: vi.fn() },
    },
  },
}));

vi.mock("../../../src/config/redis.js", () => ({
  redis: {
    incr: vi.fn().mockResolvedValue(1),
    expire: vi.fn().mockResolvedValue(1),
    ttl: vi.fn().mockResolvedValue(3600),
  },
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

vi.mock("../../../src/cache/index.js", () => ({
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheKeyPattern: (...p: (string | number)[]) => `${p.join(":")}:*`,
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
  cacheKey: (...p: (string | number)[]) => p.join(":"),
}));

import { db } from "../../../src/config/database.js";
import { redis } from "../../../src/config/redis.js";
import { quizService } from "../../../src/modules/quizzes/quiz.service.js";
import {
  generateQuizSchema,
  generateQuizBatchSchema,
} from "../../../src/modules/quizzes/quiz.types.js";
import { ValidationError } from "../../../src/utils/errors.js";

const mockDb = vi.mocked(db, true);

const USER_ID = "11111111-1111-4111-8111-111111111111";
const COURSE_ID = "22222222-2222-4222-8222-222222222222";

const COURSE_WITH_MODULES = {
  id: COURSE_ID,
  modules: [
    { id: "intro", title: "Intro" },
    { id: "advanced", title: "Advanced" },
  ],
};

const EXISTING_QUIZ = {
  id: "quiz-1",
  courseId: COURSE_ID,
  moduleId: "intro",
  questions: [{ id: "q1", text: "2+2?", options: ["3", "4"], correctIndex: 1 }],
  createdAt: new Date(),
};

function selectReturning(rows: unknown[]) {
  return {
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockResolvedValue(rows),
    }),
  };
}

describe("generateQuiz module validation (#804)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (mockDb.query.enrollments.findFirst as any).mockResolvedValue({ id: "enr-1" });
    (mockDb.query.courses.findFirst as any).mockResolvedValue(COURSE_WITH_MODULES);
  });

  it("rejects a moduleId that is not one of the course's modules", async () => {
    await expect(
      quizService.generateQuiz(USER_ID, { courseId: COURSE_ID, moduleId: "bonus" }),
    ).rejects.toThrow(ValidationError);
  });

  it("rejects before touching the rate-limit counter or creating a quiz", async () => {
    await expect(
      quizService.generateQuiz(USER_ID, { courseId: COURSE_ID, moduleId: "bonus" }),
    ).rejects.toThrow(ValidationError);

    expect(redis.incr).not.toHaveBeenCalled();
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("continues to serve a valid module of the course", async () => {
    (mockDb.query.quizzes.findFirst as any).mockResolvedValue(EXISTING_QUIZ);

    const quiz = await quizService.generateQuiz(USER_ID, {
      courseId: COURSE_ID,
      moduleId: "intro",
    });

    expect(quiz.id).toBe("quiz-1");
    expect(quiz.moduleId).toBe("intro");
  });
});

describe("retryQuiz module validation (#804)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (mockDb.query.enrollments.findFirst as any).mockResolvedValue({ id: "enr-1" });
    (mockDb.query.courses.findFirst as any).mockResolvedValue(COURSE_WITH_MODULES);
  });

  it("rejects retrying a quiz whose moduleId is not part of the course", async () => {
    mockDb.select
      .mockReturnValueOnce(
        selectReturning([{ ...EXISTING_QUIZ, moduleId: "bonus" }]) as any,
      )
      .mockReturnValueOnce(
        selectReturning([{ id: "sub-1", superseded: false }]) as any,
      );

    await expect(quizService.retryQuiz(USER_ID, "quiz-1")).rejects.toThrow(
      ValidationError,
    );
    expect(redis.incr).not.toHaveBeenCalled();
    expect(mockDb.insert).not.toHaveBeenCalled();
  });
});

describe("generation schemas cap moduleId at the column width (#804)", () => {
  const ok = "m".repeat(100);
  const tooLong = "m".repeat(101);

  it("generateQuizSchema accepts 100 chars and rejects 101", () => {
    expect(generateQuizSchema.safeParse({ courseId: COURSE_ID, moduleId: ok }).success).toBe(true);
    expect(
      generateQuizSchema.safeParse({ courseId: COURSE_ID, moduleId: tooLong }).success,
    ).toBe(false);
  });

  it("generateQuizBatchSchema rejects any oversized moduleId", () => {
    expect(
      generateQuizBatchSchema.safeParse({ courseId: COURSE_ID, moduleIds: [ok] }).success,
    ).toBe(true);
    expect(
      generateQuizBatchSchema.safeParse({ courseId: COURSE_ID, moduleIds: ["intro", tooLong] })
        .success,
    ).toBe(false);
  });
});
