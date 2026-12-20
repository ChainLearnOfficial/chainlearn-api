import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { buildApp } from "../../src/server.js";
import { db } from "../../src/config/database.js";
import { users, sessions } from "../../src/database/schema.js";

/**
 * E2E tests for session management endpoints (#633).
 *
 * Covers:
 * - GET /api/v1/auth/sessions (listing active sessions)
 * - DELETE /api/v1/auth/sessions/:sessionId (revoking individual session)
 */
describe("Sessions API (#633)", () => {
  let app: FastifyInstance;

  const userAId = "a1111111-1111-4111-8111-111111111111";
  const userAAddress =
    "GALICE0000000000000000000000000000000000000000000000000000000";
  const userBId = "b2222222-2222-4222-8222-222222222222";
  const userBAddress =
    "GBOB000000000000000000000000000000000000000000000000000000000";
  const userASessionId = "c1111111-1111-4111-8111-111111111111";
  const userBSessionId = "c2222222-2222-4222-8222-222222222222";

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();

    await db
      .insert(users)
      .values([
        {
          id: userAId,
          stellarAddress: userAAddress,
          displayName: "Session User A",
          isAdmin: false,
        },
        {
          id: userBId,
          stellarAddress: userBAddress,
          displayName: "Session User B",
          isAdmin: false,
        },
      ])
      .onConflictDoNothing();
  });

  afterAll(async () => {
    await db.delete(sessions).where(eq(sessions.userId, userAId));
    await db.delete(sessions).where(eq(sessions.userId, userBId));
    await db.delete(users).where(eq(users.id, userAId));
    await db.delete(users).where(eq(users.id, userBId));
    await app.close();
  });

  beforeEach(async () => {
    await db.delete(sessions).where(eq(sessions.userId, userAId));
    await db.delete(sessions).where(eq(sessions.userId, userBId));

    await db.insert(sessions).values([
      {
        id: userASessionId,
        userId: userAId,
        tokenId: "jti-session-user-a-0001",
        deviceInfo: "Test Browser A",
        ipAddress: "127.0.0.1",
      },
      {
        id: userBSessionId,
        userId: userBId,
        tokenId: "jti-session-user-b-0001",
        deviceInfo: "Test Browser B",
        ipAddress: "127.0.0.2",
      },
    ]);
  });

  const tokenFor = (sub: string, stellarAddress = userAAddress) =>
    app.jwt.sign({
      sub,
      stellarAddress,
    });

  describe("GET /api/v1/auth/sessions", () => {
    it("rejects unauthenticated requests", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/auth/sessions",
      });

      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.payload);
      expect(body.error).toBe("UNAUTHORIZED");
    });

    it("rejects malformed authorization header", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/auth/sessions",
        headers: {
          authorization: "Bearer invalid.jwt.token",
        },
      });

      expect(response.statusCode).toBe(401);
    });

    it("lists only the authenticated user's active sessions", async () => {
      const token = tokenFor(userAId, userAAddress);
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/auth/sessions",
        headers: {
          authorization: `Bearer ${token}`,
        },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.success).toBe(true);
      expect(Array.isArray(body.data)).toBe(true);
      expect(body.data).toHaveLength(1);
      expect(body.data[0].id).toBe(userASessionId);
    });
  });

  describe("DELETE /api/v1/auth/sessions/:sessionId", () => {
    it("rejects unauthenticated requests", async () => {
      const response = await app.inject({
        method: "DELETE",
        url: `/api/v1/auth/sessions/${userBSessionId}`,
      });

      expect(response.statusCode).toBe(401);
    });

    it("validates uuid format for sessionId param", async () => {
      const token = tokenFor(userAId, userAAddress);
      const response = await app.inject({
        method: "DELETE",
        url: "/api/v1/auth/sessions/not-a-valid-uuid",
        headers: {
          authorization: `Bearer ${token}`,
        },
      });

      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.payload);
      expect(body.error).toBe("VALIDATION_ERROR");
    });

    it("revokes the authenticated user's own session", async () => {
      const token = tokenFor(userAId, userAAddress);
      const response = await app.inject({
        method: "DELETE",
        url: `/api/v1/auth/sessions/${userASessionId}`,
        headers: {
          authorization: `Bearer ${token}`,
        },
      });

      expect(response.statusCode).toBe(200);

      const [row] = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, userASessionId));
      expect(row?.revokedAt).not.toBeNull();
    });

    it("denies revoking another user's session with 404", async () => {
      const tokenA = tokenFor(userAId, userAAddress);
      const response = await app.inject({
        method: "DELETE",
        url: `/api/v1/auth/sessions/${userBSessionId}`,
        headers: {
          authorization: `Bearer ${tokenA}`,
        },
      });

      expect(response.statusCode).toBe(404);

      const [row] = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, userBSessionId));
      expect(row?.revokedAt).toBeNull();
    });

    it("returns 404 for a non-existent session UUID", async () => {
      const token = tokenFor(userAId, userAAddress);
      const response = await app.inject({
        method: "DELETE",
        url: "/api/v1/auth/sessions/00000000-0000-4000-8000-000000000000",
        headers: {
          authorization: `Bearer ${token}`,
        },
      });

      expect(response.statusCode).toBe(404);
    });
  });
});
