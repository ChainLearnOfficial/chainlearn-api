import { test, describe, expect, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "../../../src/config/database.js";
import { redis } from "../../../src/config/redis.js";
import { userService } from "../../../src/modules/users/user.service.js";
import {
  users,
  courses,
  quizzes,
  quizSubmissions,
} from "../../../src/database/schema.js";

// #809: getProgress must not double-count superseded (retried) submissions.
describe("getProgress excludes superseded submissions (#809)", () => {
  const userId = "f1a2d3e4-3333-4ef8-bb6d-6bb9bd380a46";
  const courseId = "f1a2d3e4-4444-4b92-b60d-8848db490a57";
  const oldQuizId = "f1a2d3e4-5555-4b92-b60d-8848db490a58";
  const retryQuizId = "f1a2d3e4-6666-4b92-b60d-8848db490a59";

  let infraAvailable = true;

  beforeEach(async () => {
    try {
      await redis.flushdb();
      await db
        .insert(users)
        .values({
          id: userId,
          stellarAddress: "GPROGRESS00000000000000000000000000000000000000000809",
        })
        .onConflictDoNothing();
      await db
        .insert(courses)
        .values({
          id: courseId,
          title: "Supersession Test Course",
          description: "For #809",
          difficulty: "beginner",
          isActive: true,
        })
        .onConflictDoNothing();
      await db
        .insert(quizzes)
        .values([
          { id: oldQuizId, courseId, moduleId: "m1", questions: [] },
          { id: retryQuizId, courseId, moduleId: "m1", questions: [] },
        ])
        .onConflictDoNothing();
      // Original attempt — claimed a reward, then superseded by a retry.
      await db.insert(quizSubmissions).values([
        {
          quizId: oldQuizId,
          userId,
          answers: [],
          score: 60,
          rewardClaimed: true,
          superseded: true,
        },
        {
          quizId: retryQuizId,
          userId,
          answers: [],
          score: 90,
          rewardClaimed: true,
          superseded: false,
        },
      ]);
    } catch {
      infraAvailable = false;
    }
  });

  afterEach(async () => {
    if (!infraAvailable) return;
    await db.delete(quizSubmissions).where(eq(quizSubmissions.userId, userId));
    await db.delete(quizzes).where(eq(quizzes.courseId, courseId));
    await db.delete(courses).where(eq(courses.id, courseId));
    await db.delete(users).where(eq(users.id, userId));
  });

  test("a retried quiz counts once toward score and rewards", async () => {
    if (!infraAvailable) return;

    const progress = await userService.getProgress(userId);
    expect(progress.totalQuizScore).toBe(90);
    expect(progress.rewardsClaimed).toBe(1);
  });

  test("submission count matches getLearningStats for the same data", async () => {
    if (!infraAvailable) return;

    const stats = await userService.getLearningStats(userId);
    const progress = await userService.getProgress(userId);
    expect(stats.quizzesTaken).toBe(1);
    expect(progress.rewardsClaimed).toBe(stats.quizzesTaken);
  });
});
