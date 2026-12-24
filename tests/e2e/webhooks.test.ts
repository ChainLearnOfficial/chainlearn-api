import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { eq, inArray } from "drizzle-orm";
import { buildApp } from "../../src/server.js";
import { db } from "../../src/config/database.js";
import { users, webhooks } from "../../src/database/schema.js";

describe("Webhook System API (Issue #320)", () => {
  let app: FastifyInstance;

  const nonAdminUserId = crypto.randomUUID();
  const nonAdminAddress =
    `GALICE${crypto.randomBytes(25).toString("hex").toUpperCase()}`.slice(0, 56);
  const adminUserId = crypto.randomUUID();
  const adminAddress =
    `GADMIN${crypto.randomBytes(25).toString("hex").toUpperCase()}`.slice(0, 56);
  const preExistingWebhookIds = new Set<string>();

  async function deleteCreatedWebhooks() {
    const rows = await db.select({ id: webhooks.id }).from(webhooks);
    const toDelete = rows
      .map((r) => r.id)
      .filter((id) => !preExistingWebhookIds.has(id));
    if (toDelete.length > 0) {
      await db.delete(webhooks).where(inArray(webhooks.id, toDelete));
    }
  }

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();

    const existing = await db.select({ id: webhooks.id }).from(webhooks);
    for (const row of existing) {
      preExistingWebhookIds.add(row.id);
    }

    await db
      .insert(users)
      .values([
        {
          id: nonAdminUserId,
          stellarAddress: nonAdminAddress,
          displayName: "Webhook Non-Admin",
          isAdmin: false,
        },
        {
          id: adminUserId,
          stellarAddress: adminAddress,
          displayName: "Webhook Admin",
          isAdmin: true,
        },
      ]);
  });

  afterAll(async () => {
    await deleteCreatedWebhooks();
    await db.delete(users).where(eq(users.id, nonAdminUserId));
    await db.delete(users).where(eq(users.id, adminUserId));
    await app.close();
  });

  beforeEach(async () => {
    await deleteCreatedWebhooks();
  });

  const createAdminToken = () =>
    app.jwt.sign({
      sub: adminUserId,
      stellarAddress: adminAddress,
    });

  const createNonAdminToken = () =>
    app.jwt.sign({
      sub: nonAdminUserId,
      stellarAddress: nonAdminAddress,
    });

  describe("POST /api/v1/admin/webhooks", () => {
    it("should require authentication", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/admin/webhooks",
        payload: {
          url: "https://example.com/webhooks",
          events: ["enrollment.created"],
        },
      });

      expect(response.statusCode).toBe(401);
    });

    it("should require admin access", async () => {
      const token = createNonAdminToken();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/admin/webhooks",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          url: "https://example.com/webhooks",
          events: ["enrollment.created"],
        },
      });

      expect(response.statusCode).toBe(403);
    });

    it("should create webhook with valid payload", async () => {
      const token = createAdminToken();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/admin/webhooks",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          url: "https://example.com/webhooks",
          events: ["enrollment.created", "quiz.submitted"],
        },
      });

      expect(response.statusCode).toBe(201);
      const body = JSON.parse(response.payload);
      expect(body.data).toHaveProperty("id");
      expect(body.data.url).toBe("https://example.com/webhooks");
      expect(body.data.events).toEqual(["enrollment.created", "quiz.submitted"]);
      expect(body.data.active).toBe(true);
    });

    it("should reject invalid URL format", async () => {
      const token = createAdminToken();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/admin/webhooks",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          url: "not-a-valid-url",
          events: ["enrollment.created"],
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it("should require at least one event", async () => {
      const token = createAdminToken();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/admin/webhooks",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          url: "https://example.com/webhooks",
          events: [],
        },
      });

      expect(response.statusCode).toBe(400);
    });
  });

  describe("GET /api/v1/admin/webhooks", () => {
    it("should require authentication", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/admin/webhooks",
      });

      expect(response.statusCode).toBe(401);
    });

    it("should list webhooks", async () => {
      const token = createAdminToken();

      const response = await app.inject({
        method: "GET",
        url: "/api/v1/admin/webhooks",
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(Array.isArray(body.data)).toBe(true);
      expect(body.pagination).toBeDefined();
      expect(typeof body.pagination.total).toBe("number");
    });
  });

  describe("GET /api/v1/admin/webhooks/:id", () => {
    it("should require authentication", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/admin/webhooks/00000000-0000-0000-0000-000000000000",
      });

      expect(response.statusCode).toBe(401);
    });

    it("should return 404 for non-existent webhook", async () => {
      const token = createAdminToken();

      const response = await app.inject({
        method: "GET",
        url: "/api/v1/admin/webhooks/00000000-0000-0000-0000-000000000000",
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe("PUT /api/v1/admin/webhooks/:id", () => {
    it("should require authentication", async () => {
      const response = await app.inject({
        method: "PUT",
        url: "/api/v1/admin/webhooks/00000000-0000-0000-0000-000000000000",
        payload: { active: false },
      });

      expect(response.statusCode).toBe(401);
    });

    it("should update webhook", async () => {
      const token = createAdminToken();

      const createResponse = await app.inject({
        method: "POST",
        url: "/api/v1/admin/webhooks",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          url: "https://example.com/webhooks",
          events: ["enrollment.created"],
        },
      });

      expect(createResponse.statusCode).toBe(201);
      const createBody = JSON.parse(createResponse.payload);
      const webhookId = createBody.data.id;

      const updateResponse = await app.inject({
        method: "PUT",
        url: `/api/v1/admin/webhooks/${webhookId}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { active: false },
      });

      expect(updateResponse.statusCode).toBe(200);
    });
  });

  describe("DELETE /api/v1/admin/webhooks/:id", () => {
    it("should require authentication", async () => {
      const response = await app.inject({
        method: "DELETE",
        url: "/api/v1/admin/webhooks/00000000-0000-0000-0000-000000000000",
      });

      expect(response.statusCode).toBe(401);
    });
  });

  describe("POST /api/v1/admin/webhooks/:id/rotate-secret", () => {
    it("should require authentication", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/admin/webhooks/00000000-0000-0000-0000-000000000000/rotate-secret",
      });

      expect(response.statusCode).toBe(401);
    });

    it("should return new secret on rotation", async () => {
      const token = createAdminToken();

      const createResponse = await app.inject({
        method: "POST",
        url: "/api/v1/admin/webhooks",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          url: "https://example.com/webhooks",
          events: ["enrollment.created"],
        },
      });

      expect(createResponse.statusCode).toBe(201);
      const createBody = JSON.parse(createResponse.payload);
      const webhookId = createBody.data.id;

      const rotateResponse = await app.inject({
        method: "POST",
        url: `/api/v1/admin/webhooks/${webhookId}/rotate-secret`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(rotateResponse.statusCode).toBe(200);
      const body = JSON.parse(rotateResponse.payload);
      expect(body.data).toHaveProperty("secret");
      expect(typeof body.data.secret).toBe("string");
      expect(body.data.secret.length).toBe(64);
    });
  });

  describe("GET /api/v1/admin/webhooks/:id/attempts", () => {
    it("should require authentication", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/admin/webhooks/00000000-0000-0000-0000-000000000000/attempts",
      });

      expect(response.statusCode).toBe(401);
    });
  });

  describe("GET /api/v1/admin/webhooks/:id/stats", () => {
    it("should require authentication", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/admin/webhooks/00000000-0000-0000-0000-000000000000/stats",
      });

      expect(response.statusCode).toBe(401);
    });

    it("should return webhook statistics", async () => {
      const token = createAdminToken();

      const createResponse = await app.inject({
        method: "POST",
        url: "/api/v1/admin/webhooks",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          url: "https://example.com/webhooks",
          events: ["enrollment.created"],
        },
      });

      expect(createResponse.statusCode).toBe(201);
      const createBody = JSON.parse(createResponse.payload);
      const webhookId = createBody.data.id;

      const statsResponse = await app.inject({
        method: "GET",
        url: `/api/v1/admin/webhooks/${webhookId}/stats`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(statsResponse.statusCode).toBe(200);
      const body = JSON.parse(statsResponse.payload);
      expect(body.data).toHaveProperty("totalAttempts");
      expect(body.data).toHaveProperty("succeeded");
      expect(body.data).toHaveProperty("failed");
      expect(body.data).toHaveProperty("pending");
      expect(body.data).toHaveProperty("successRate");
    });
  });
});
