import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/server.js";

describe("Health endpoints", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("returns liveness status without dependency checks", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/health/live",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(response.json()).toEqual({ status: "ok" });
  });

  it("returns combined readiness checks", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/health/ready",
    });

    expect([200, 503]).toContain(response.statusCode);
    expect(response.headers["content-type"]).toContain("application/json");

    const body = response.json();
    expect(body.status).toBe(response.statusCode === 200 ? "healthy" : "degraded");
    expect(body.timestamp).toBeTypeOf("string");
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
    expect(body.uptime).toBeGreaterThanOrEqual(0);
    expect(body.checks).toEqual(
      expect.objectContaining({
        database: expect.stringMatching(/^(ok|error)$/),
        redis: expect.stringMatching(/^(ok|error)$/),
        horizon: expect.stringMatching(/^(ok|error)$/),
        soroban: expect.stringMatching(/^(ok|error)$/),
      }),
    );
  }, 15_000);

  it("returns the combined health status", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/health",
    });

    expect([200, 503]).toContain(response.statusCode);
    expect(response.headers["content-type"]).toContain("application/json");

    const body = response.json();
    expect(body.status).toBe(response.statusCode === 200 ? "ready" : "not_ready");
    expect(body.checks).toEqual(
      expect.objectContaining({
        database: expect.stringMatching(/^(ok|error)$/),
        redis: expect.stringMatching(/^(ok|error)$/),
        horizon: expect.stringMatching(/^(ok|error)$/),
        soroban: expect.stringMatching(/^(ok|error)$/),
      }),
    );
  }, 15_000);

  it.each([
    ["redis", "/health/redis"],
    ["database", "/health/database"],
    ["ai", "/health/ai"],
  ])("returns a per-service %s health result", async (_service, url) => {
    const response = await app.inject({ method: "GET", url });

    expect([200, 503]).toContain(response.statusCode);
    expect(response.headers["content-type"]).toContain("application/json");

    const body = response.json();
    expect(body.status).toBe(response.statusCode === 200 ? "ok" : "down");
    expect(body.latencyMs).toBeGreaterThanOrEqual(0);
  }, 15_000);

  it("returns Horizon and Soroban checks from the Stellar health endpoint", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/health/stellar",
    });

    expect([200, 503]).toContain(response.statusCode);
    expect(response.headers["content-type"]).toContain("application/json");

    const body = response.json();
    expect(body.status).toBe(response.statusCode === 200 ? "ok" : "down");
    expect(body.latencyMs).toBeGreaterThanOrEqual(0);
    expect(body.checks).toEqual(
      expect.objectContaining({
        horizon: expect.objectContaining({
          status: expect.stringMatching(/^(ok|degraded|down)$/),
          latencyMs: expect.any(Number),
        }),
        soroban: expect.objectContaining({
          status: expect.stringMatching(/^(ok|degraded|down)$/),
          latencyMs: expect.any(Number),
        }),
      }),
    );
  }, 15_000);
});
