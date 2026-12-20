import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { eq } from "drizzle-orm";
import { buildApp } from "../../src/server.js";
import { db } from "../../src/config/database.js";
import { users, courses, quizzes, quizFeedback } from "../../src/database/schema.js";
import { quizService } from "../../src/modules/quizzes/quiz.service.js";

describe("GET /api/v1/quizzes/:id/feedback/summary (E2E)", () => {
  let app: FastifyInstance;
  const userId = randomUUID();
  const courseId = randomUUID();
  const quizId = randomUUID();

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();

    await db.insert(users).values({
      id: userId,
      stellarAddress: Keypair.random().publicKey(),
      displayName: "Feedback User",
      isAdmin: true,
    });

    await db.insert(courses).values({
      id: courseId,
      title: "Quiz Feedback Course",
      description: "Course for feedback summary E2E",
      difficulty: "beginner",
      isActive: true,
    });

    await db.insert(quizzes).values({
      id: quizId,
      courseId,
      moduleId: "m1",
      questions: [{ id: "q1", prompt: "Q1?", options: ["A", "B"], correctIndex: 0 }],
    });
  });

  beforeEach(async () => {
    await db.delete(quizFeedback).where(eq(quizFeedback.quizId, quizId));
  });

  afterAll(async () => {
    await db.delete(quizFeedback).where(eq(quizFeedback.quizId, quizId));
    await db.delete(quizzes).where(eq(quizzes.id, quizId));
    await db.delete(courses).where(eq(courses.id, courseId));
    await db.delete(users).where(eq(users.id, userId));
    await app.close();
  });

  it("rejects unauthenticated requests with 401", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/quizzes/${quizId}/feedback/summary`,
    });

    expect(res.statusCode).toBe(401);
  });

  it("returns an empty summary when no feedback exists for the quiz", async () => {
    const summary = await quizService.getFeedbackSummary(quizId);
    expect(summary).toEqual([]);
  });

  it("aggregates feedback counts per questionId for seeded feedback", async () => {
    await db.insert(quizFeedback).values([
      { quizId, userId, questionId: "q1", type: "unclear", comment: "Too vague" },
      { quizId, userId, questionId: "q1", type: "unclear", comment: "Still vague" },
      { quizId, userId, questionId: "q1", type: "wrong", comment: "Bad key" },
      { quizId, userId, questionId: "q2", type: "other", comment: "Typo" },
    ]);

    const summary = await quizService.getFeedbackSummary(quizId);
    const q1 = summary.find((s) => s.questionId === "q1");
    const q2 = summary.find((s) => s.questionId === "q2");

    expect(q1).toEqual({
      questionId: "q1",
      total: 3,
      counts: { unclear: 2, wrong: 1, other: 0 },
    });
    expect(q2).toEqual({
      questionId: "q2",
      total: 1,
      counts: { unclear: 0, wrong: 0, other: 1 },
    });

    const filtered = await quizService.getFeedbackSummary(quizId, "q1");
    expect(filtered).toEqual([q1]);
  });
});
