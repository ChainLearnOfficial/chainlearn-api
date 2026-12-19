import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/server.js";
import { db } from "../../src/config/database.js";
import { courses, users } from "../../src/database/schema.js";

describe("Admin Quiz Management API", () => {
  let app: FastifyInstance;

  const adminUserId = randomUUID();
  const nonAdminUserId = randomUUID();
  const adminStellarAddress =
    "GADMINQUIZMANAGEMENT0000000000000000000000000000000000000".slice(0, 56);
  const nonAdminStellarAddress =
    "GNONADMINQUIZMANAGEMENT00000000000000000000000000000000000".slice(0, 56);
  const createdCourseIds: string[] = [];

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();

    await db.insert(users).values({
      id: adminUserId,
      stellarAddress: adminStellarAddress,
      displayName: "Quiz Admin",
      isAdmin: true,
    }).onConflictDoNothing();

    await db.insert(users).values({
      id: nonAdminUserId,
      stellarAddress: nonAdminStellarAddress,
      displayName: "Quiz Non-Admin",
      isAdmin: false,
    }).onConflictDoNothing();
  });

  afterAll(async () => {
    for (const courseId of createdCourseIds) {
      await db.delete(courses).where(eq(courses.id, courseId));
    }
    await db.delete(users).where(eq(users.id, adminUserId));
    await db.delete(users).where(eq(users.id, nonAdminUserId));
    await app.close();
  });

  const adminToken = () =>
    app.jwt.sign({ sub: adminUserId, stellarAddress: adminStellarAddress });

  const nonAdminToken = () =>
    app.jwt.sign({ sub: nonAdminUserId, stellarAddress: nonAdminStellarAddress });

  const question = (overrides: Record<string, unknown> = {}) => ({
    id: "question-1",
    text: "What is the native asset of Stellar?",
    options: ["XLM", "BTC"],
    correctIndex: 0,
    correctFeedback: "Correct.",
    incorrectFeedback: "Try again.",
    ...overrides,
  });

  const setupCourseAndModule = async (label: string) => {
    const [course] = await db
      .insert(courses)
      .values({
        title: `Admin Quiz ${label}`,
        description: "Quiz management E2E fixture",
      })
      .returning();
    createdCourseIds.push(course!.id);

    const moduleResponse = await app.inject({
      method: "POST",
      url: `/api/v1/admin/courses/${course!.id}/modules`,
      headers: { authorization: `Bearer ${adminToken()}` },
      payload: { title: `${label} Module`, description: "Module fixture" },
    });
    expect(moduleResponse.statusCode).toBe(201);

    const moduleId = moduleResponse.json().data.id as string;
    return { courseId: course!.id, moduleId };
  };

  const createQuiz = async (courseId: string, moduleId: string) =>
    app.inject({
      method: "POST",
      url: `/api/v1/admin/courses/${courseId}/modules/${moduleId}/quizzes`,
      headers: { authorization: `Bearer ${adminToken()}` },
      payload: { questions: [question()] },
    });

  it("rejects unauthenticated and non-admin quiz creation", async () => {
    const { courseId, moduleId } = await setupCourseAndModule("Auth");
    const url = `/api/v1/admin/courses/${courseId}/modules/${moduleId}/quizzes`;

    const unauthenticated = await app.inject({
      method: "POST",
      url,
      payload: { questions: [question()] },
    });
    expect(unauthenticated.statusCode).toBe(401);

    const nonAdmin = await app.inject({
      method: "POST",
      url,
      headers: { authorization: `Bearer ${nonAdminToken()}` },
      payload: { questions: [question()] },
    });
    expect(nonAdmin.statusCode).toBe(403);
  });

  it("creates a manually authored quiz", async () => {
    const { courseId, moduleId } = await setupCourseAndModule("Create");
    const response = await createQuiz(courseId, moduleId);

    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({
      courseId,
      moduleId,
      generatedFor: null,
      questionCount: 1,
      submissionCount: 0,
      archivedAt: null,
    });
    expect(body.data.questions).toEqual([question()]);
  });

  it("rejects invalid manual quiz questions", async () => {
    const { courseId, moduleId } = await setupCourseAndModule("Invalid");
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/admin/courses/${courseId}/modules/${moduleId}/quizzes`,
      headers: { authorization: `Bearer ${adminToken()}` },
      payload: {
        questions: [question({ id: "invalid", options: ["Only one"], correctIndex: 1 })],
      },
    });

    expect(response.statusCode).toBe(400);
  });

  it("replaces quiz questions through PUT", async () => {
    const { courseId, moduleId } = await setupCourseAndModule("Update");
    const created = await createQuiz(courseId, moduleId);
    const quizId = created.json().data.id as string;

    const response = await app.inject({
      method: "PUT",
      url: `/api/v1/admin/courses/${courseId}/modules/${moduleId}/quizzes/${quizId}`,
      headers: { authorization: `Bearer ${adminToken()}` },
      payload: {
        questions: [
          question({
            id: "question-2",
            text: "Which network is this API built for?",
            options: ["Stellar", "Ethereum"],
          }),
        ],
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data.questions).toEqual([
      question({
        id: "question-2",
        text: "Which network is this API built for?",
        options: ["Stellar", "Ethereum"],
      }),
    ]);
  });

  it("updates quiz metadata through POST", async () => {
    const { courseId, moduleId } = await setupCourseAndModule("Metadata");
    const created = await createQuiz(courseId, moduleId);
    const quizId = created.json().data.id as string;

    const response = await app.inject({
      method: "POST",
      url: `/api/v1/admin/courses/${courseId}/modules/${moduleId}/quizzes/${quizId}`,
      headers: { authorization: `Bearer ${adminToken()}` },
      payload: { metadata: { difficulty: "beginner", passRequired: true } },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data.metadata).toMatchObject({
      difficulty: "beginner",
      passRequired: true,
    });
  });

  it("archives and unarchives a quiz", async () => {
    const { courseId, moduleId } = await setupCourseAndModule("Archive");
    const created = await createQuiz(courseId, moduleId);
    const quizId = created.json().data.id as string;
    const url = `/api/v1/admin/courses/${courseId}/modules/${moduleId}/quizzes/${quizId}`;

    const archived = await app.inject({
      method: "POST",
      url: `${url}/archive`,
      headers: { authorization: `Bearer ${adminToken()}` },
    });
    expect(archived.statusCode).toBe(200);
    expect(archived.json().data.archivedAt).not.toBeNull();

    const unarchived = await app.inject({
      method: "POST",
      url,
      headers: { authorization: `Bearer ${adminToken()}` },
      payload: { archived: false },
    });
    expect(unarchived.statusCode).toBe(200);
    expect(unarchived.json().data.archivedAt).toBeNull();
  });

  it("deletes a quiz and reports the deletion result", async () => {
    const { courseId, moduleId } = await setupCourseAndModule("Delete");
    const created = await createQuiz(courseId, moduleId);
    const quizId = created.json().data.id as string;

    const response = await app.inject({
      method: "DELETE",
      url: `/api/v1/admin/courses/${courseId}/modules/${moduleId}/quizzes/${quizId}`,
      headers: { authorization: `Bearer ${adminToken()}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      quizId,
      courseId,
      moduleId,
      submissionsDeleted: 0,
      claimedRewardsDeleted: 0,
    });

    const listResponse = await app.inject({
      method: "GET",
      url: `/api/v1/admin/courses/${courseId}/modules/${moduleId}/quizzes`,
      headers: { authorization: `Bearer ${adminToken()}` },
    });
    expect(listResponse.statusCode).toBe(200);
    expect(listResponse.json().data).not.toContainEqual(
      expect.objectContaining({ id: quizId }),
    );
  });
});
