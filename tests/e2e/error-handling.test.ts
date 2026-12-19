import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { buildApp } from "../../src/server.js";
import { db } from "../../src/config/database.js";
import { users } from "../../src/database/schema.js";

describe("API error handling", () => {
  let app: FastifyInstance;

  const nonAdminUserId = "d1a2d3e4-3333-4ef8-bb6d-6bb9bd380b97";
  const nonAdminStellarAddress =
    "GERRORNONADMIN00000000000000000000000000000000000000000";

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();

    await db
      .insert(users)
      .values({
        id: nonAdminUserId,
        stellarAddress: nonAdminStellarAddress,
        displayName: "Error Handling Non-Admin",
        isAdmin: false,
      })
      .onConflictDoNothing();
  });

  afterAll(async () => {
    await db.delete(users).where(eq(users.id, nonAdminUserId));
    await app.close();
  });

  it("returns a structured 400 validation error", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/challenge",
      payload: { stellarAddress: "invalid" },
    });

    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.payload);
    expect(body).toMatchObject({
      statusCode: 400,
      error: "VALIDATION_ERROR",
      message: "Validation failed",
      details: {
        body: expect.arrayContaining([
          expect.stringContaining("stellarAddress"),
        ]),
      },
    });
    expect(Object.keys(body).sort()).toEqual([
      "details",
      "error",
      "message",
      "statusCode",
    ]);
    expect(Object.keys(body.details)).toEqual(["body"]);
  });

  it("returns a structured 401 unauthorized error", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/users/me",
    });

    expect(response.statusCode).toBe(401);
    expect(JSON.parse(response.payload)).toEqual({
      statusCode: 401,
      error: "UNAUTHORIZED",
      message: "Invalid or expired token",
    });
  });

  it("returns a structured 403 forbidden error", async () => {
    const token = app.jwt.sign({
      sub: nonAdminUserId,
      stellarAddress: nonAdminStellarAddress,
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/admin/dashboard",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.payload)).toEqual({
      statusCode: 403,
      error: "FORBIDDEN",
      message: "Admin access required",
    });
  });

  it("returns a structured 404 route-not-found error", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/route-that-does-not-exist",
    });

    expect(response.statusCode).toBe(404);
    expect(JSON.parse(response.payload)).toEqual({
      statusCode: 404,
      error: "NOT_FOUND",
      message: "Route not found",
    });
  });
});
