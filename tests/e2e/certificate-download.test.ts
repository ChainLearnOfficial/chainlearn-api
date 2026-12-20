import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { buildApp } from "../../src/server.js";
import { db } from "../../src/config/database.js";
import { users, courses, credentials } from "../../src/database/schema.js";

/**
 * E2E tests for certificate download endpoints (#638).
 *
 * Covers:
 * - GET /api/v1/credentials/:id/certificate (download certificate payload/format)
 * - GET /api/v1/courses/:id/completion-certificate (download course completion PDF)
 */
describe("Certificate Download API (#638)", () => {
  let app: FastifyInstance;

  const userAId = "a1111111-1111-4111-8111-111111111111";
  const userAAddress =
    "GALICE0000000000000000000000000000000000000000000000000000000";
  const userBId = "b2222222-2222-4222-8222-222222222222";
  const userBAddress =
    "GBOB000000000000000000000000000000000000000000000000000000000";
  const courseId = "c0000000-0000-4000-8000-000000000001";
  const userACredentialId = "c1111111-1111-4111-8111-111111111111";
  const userBCredentialId = "c2222222-2222-4222-8222-222222222222";

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();

    await db
      .insert(users)
      .values([
        {
          id: userAId,
          stellarAddress: userAAddress,
          displayName: "Cert User A",
          isAdmin: false,
        },
        {
          id: userBId,
          stellarAddress: userBAddress,
          displayName: "Cert User B",
          isAdmin: false,
        },
      ])
      .onConflictDoNothing();

    await db
      .insert(courses)
      .values({
        id: courseId,
        title: "Certificate Download Test Course",
        description: "Course fixture for certificate download tests",
        difficulty: "beginner",
        isActive: true,
      })
      .onConflictDoNothing();
  });

  afterAll(async () => {
    await db.delete(credentials).where(eq(credentials.userId, userAId));
    await db.delete(credentials).where(eq(credentials.userId, userBId));
    await db.delete(courses).where(eq(courses.id, courseId));
    await db.delete(users).where(eq(users.id, userAId));
    await db.delete(users).where(eq(users.id, userBId));
    await app.close();
  });

  beforeEach(async () => {
    await db.delete(credentials).where(eq(credentials.userId, userAId));
    await db.delete(credentials).where(eq(credentials.userId, userBId));

    await db.insert(credentials).values([
      {
        id: userACredentialId,
        userId: userAId,
        courseId,
        score: 95,
        revoked: false,
      },
      {
        id: userBCredentialId,
        userId: userBId,
        courseId,
        score: 88,
        revoked: false,
      },
    ]);
  });

  const tokenFor = (sub: string, stellarAddress = userAAddress) =>
    app.jwt.sign({
      sub,
      stellarAddress,
    });

  describe("GET /api/v1/credentials/:id/certificate", () => {
    it("rejects unauthenticated requests", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/api/v1/credentials/${userACredentialId}/certificate`,
      });

      expect(response.statusCode).toBe(401);
    });

    it("rejects invalid certificate UUID param", async () => {
      const token = tokenFor(userAId, userAAddress);
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/credentials/invalid-uuid/certificate",
        headers: {
          authorization: `Bearer ${token}`,
        },
      });

      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.payload);
      expect(body.error).toBe("VALIDATION_ERROR");
    });

    it("downloads the authenticated user's own certificate", async () => {
      const token = tokenFor(userAId, userAAddress);
      const response = await app.inject({
        method: "GET",
        url: `/api/v1/credentials/${userACredentialId}/certificate`,
        headers: {
          authorization: `Bearer ${token}`,
        },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.success).toBe(true);
      expect(body.data.credentialId).toBe(userACredentialId);
    });

    it("denies downloading another user's certificate with 404", async () => {
      const tokenA = tokenFor(userAId, userAAddress);
      const response = await app.inject({
        method: "GET",
        url: `/api/v1/credentials/${userBCredentialId}/certificate`,
        headers: {
          authorization: `Bearer ${tokenA}`,
        },
      });

      expect(response.statusCode).toBe(404);
    });

    it("returns 404 for a non-existent certificate UUID", async () => {
      const token = tokenFor(userAId, userAAddress);
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/credentials/00000000-0000-4000-8000-000000000000/certificate",
        headers: {
          authorization: `Bearer ${token}`,
        },
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe("GET /api/v1/courses/:id/completion-certificate", () => {
    it("rejects unauthenticated requests", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/api/v1/courses/${courseId}/completion-certificate`,
      });

      expect(response.statusCode).toBe(401);
    });

    it("rejects invalid course UUID param", async () => {
      const token = tokenFor(userAId, userAAddress);
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/courses/not-uuid/completion-certificate",
        headers: {
          authorization: `Bearer ${token}`,
        },
      });

      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.payload);
      expect(body.error).toBe("VALIDATION_ERROR");
    });
  });
});
