import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/server.js";

describe("API versioning", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  describe("version prefix", () => {
    it("serves v1 routes under /api/v1", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/courses",
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.success).toBe(true);
    });

    it("redirects legacy routes without a version prefix", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/courses",
      });

      expect(response.statusCode).toBe(301);
      expect(response.headers.location).toBe("/api/v1/courses");
    });

    it("does not serve routes under an unsupported version", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/v2/courses",
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe("version-specific behavior", () => {
    it("adds v1 metadata to successful v1 responses", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/courses",
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.meta).toMatchObject({
        version: "v1",
        requestId: expect.any(String),
      });
      expect(body.meta.timestamp).toEqual(expect.any(String));
    });
  });

  describe("cache control headers", () => {
    it("marks v1 course listings as publicly cacheable", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/courses?page=1",
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("public, max-age=30");
    });

    it("prevents auth responses from being stored", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/challenge",
        payload: {
          stellarAddress: "invalid",
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers["cache-control"]).toBe("no-store");
    });

    it("prevents versioned error responses from being stored", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/users/me",
      });

      expect(response.statusCode).toBe(401);
      expect(response.headers["cache-control"]).toBe("no-store");
    });
  });
});
