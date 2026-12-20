import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { eq } from "drizzle-orm";
import { buildApp } from "../../src/server.js";
import { db } from "../../src/config/database.js";
import { redis } from "../../src/config/redis.js";
import { users, courses, credentials } from "../../src/database/schema.js";

describe("GET /api/v1/users/me/certificates (E2E)", () => {
  let app: FastifyInstance;
  const userId = randomUUID();
  const stellarAddress = Keypair.random().publicKey();
  const course1Id = randomUUID();
  const course2Id = randomUUID();

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();

    await db.insert(users).values({
      id: userId,
      stellarAddress,
      displayName: "Cert Lister",
    });

    await db.insert(courses).values([
      {
        id: course1Id,
        title: "Course Alpha",
        description: "First course",
        difficulty: "beginner",
        isActive: true,
      },
      {
        id: course2Id,
        title: "Course Beta",
        description: "Second course",
        difficulty: "intermediate",
        isActive: true,
      },
    ]);
  });

  beforeEach(async () => {
    await redis.flushdb();
    await db.delete(credentials).where(eq(credentials.userId, userId));
  });

  afterAll(async () => {
    await db.delete(credentials).where(eq(credentials.userId, userId));
    await db.delete(courses).where(eq(courses.id, course1Id));
    await db.delete(courses).where(eq(courses.id, course2Id));
    await db.delete(users).where(eq(users.id, userId));
    await app.close();
  });

  const authHeaders = () => ({
    authorization: `Bearer ${app.jwt.sign({ sub: userId, stellarAddress })}`,
  });

  it("returns 401 for unauthenticated requests", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/users/me/certificates",
    });

    expect(res.statusCode).toBe(401);
  });

  it("returns an empty array when the user has no certificates", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/users/me/certificates",
      headers: authHeaders(),
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload);
    expect(body.success).toBe(true);
    expect(body.data).toEqual([]);
  });

  it("returns earned certificates newest first with verification and download URLs", async () => {
    const olderId = randomUUID();
    const newerId = randomUUID();

    await db.insert(credentials).values([
      {
        id: olderId,
        userId,
        courseId: course1Id,
        score: 80,
        nftAssetCode: "CLOLD001",
        nftIssuer: Keypair.random().publicKey(),
        mintTxHash: "tx-older-hash",
        mintedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
      {
        id: newerId,
        userId,
        courseId: course2Id,
        score: 95,
        nftAssetCode: "CLNEW002",
        nftIssuer: Keypair.random().publicKey(),
        mintTxHash: "tx-newer-hash",
        mintedAt: new Date("2026-02-01T00:00:00.000Z"),
      },
    ]);

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/users/me/certificates",
      headers: authHeaders(),
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload);
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(2);

    expect(body.data[0]).toMatchObject({
      credentialId: newerId,
      courseTitle: "Course Beta",
      score: 95,
    });
    expect(body.data[0].verificationUrl).toContain("tx-newer-hash");
    expect(body.data[0].downloadUrl).toContain(newerId);

    expect(body.data[1]).toMatchObject({
      credentialId: olderId,
      courseTitle: "Course Alpha",
      score: 80,
    });
  });
});
