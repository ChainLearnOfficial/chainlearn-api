import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/server.js";

describe("OpenAPI documentation", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("serves the Swagger UI", async () => {
    const response = await app.inject({ method: "GET", url: "/docs/" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.payload).toContain("<title>Swagger UI</title>");
    expect(response.payload).toContain('id="swagger-ui"');
    expect(response.payload).toContain("swagger-ui-bundle.js");
  });

  it("serves the Swagger UI without a trailing slash", async () => {
    const response = await app.inject({ method: "GET", url: "/docs" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.payload).toContain('id="swagger-ui"');
  });

  it("loads the Swagger UI initializer", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/docs/static/swagger-initializer.js",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/javascript");
    expect(response.payload).toContain("url: resolveUrl('./json')");
  });

  it("returns a valid OpenAPI document", async () => {
    const response = await app.inject({ method: "GET", url: "/docs/json" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");

    const document = response.json();
    expect(document.openapi).toBe("3.0.3");
    expect(document.info).toMatchObject({
      title: "ChainLearn API",
      description: "API for the ChainLearn Stellar-based learning platform",
      version: "1.0.0",
    });
  });

  it("documents public and authenticated API operations", async () => {
    const response = await app.inject({ method: "GET", url: "/docs/json" });
    const document = response.json();

    expect(Object.keys(document.paths)).toContain("/api/v1/courses/");
    expect(document.paths["/api/v1/courses/"].get.parameters).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "search" })]),
    );

    expect(document.paths["/api/v1/users/me"]).toBeDefined();
    expect(document.paths["/api/v1/users/me"].get.security).toEqual(
      [{ bearerAuth: [] }],
    );
  });

  it("defines bearer authentication in the OpenAPI document", async () => {
    const response = await app.inject({ method: "GET", url: "/docs/json" });
    const document = response.json();

    expect(document.components.securitySchemes.bearerAuth).toEqual({
      type: "http",
      scheme: "bearer",
      bearerFormat: "JWT",
    });
  });

  it("returns 404 for an unknown docs asset", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/docs/unknown-docs-asset.js",
    });

    expect(response.statusCode).toBe(404);
  });
});
