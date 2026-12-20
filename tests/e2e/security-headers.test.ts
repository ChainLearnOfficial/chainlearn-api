import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/server.js";

describe("Security headers (Helmet)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("sets the configured CSP header on API responses", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/health/live",
    });

    expect(response.statusCode).toBe(200);
    const csp = response.headers["content-security-policy"];
    expect(csp).toBeTypeOf("string");

    const directives = String(csp).split(";").map((directive) => directive.trim());
    expect(directives).toContain("default-src 'none'");
    expect(directives).toContain("script-src 'self'");
    expect(directives).toContain("style-src 'self' 'unsafe-inline'");
    expect(directives).toContain("img-src 'self' data:");
    expect(directives).toContain("object-src 'none'");
    expect(directives).toContain("frame-ancestors 'none'");
  });

  it("sets HSTS with one-year duration, subdomains, and preload", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/health/live",
    });

    expect(response.headers["strict-transport-security"]).toBe(
      "max-age=31536000; includeSubDomains; preload",
    );
  });

  it("sets anti-framing, MIME-sniffing, and referrer headers", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/health/live",
    });

    expect(response.headers["x-frame-options"]).toBe("DENY");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
  });

  it("sets common Helmet headers and removes the X-Powered-By header", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/health/live",
    });

    expect(response.headers["x-powered-by"]).toBeUndefined();
    expect(response.headers["x-dns-prefetch-control"]).toBe("off");
    expect(response.headers["x-download-options"]).toBe("noopen");
  });

  it("applies security headers to error responses", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/this-route-does-not-exist",
    });

    expect(response.statusCode).toBe(404);
    expect(response.headers["content-security-policy"]).toBeTruthy();
    expect(response.headers["strict-transport-security"]).toBe(
      "max-age=31536000; includeSubDomains; preload",
    );
    expect(response.headers["x-frame-options"]).toBe("DENY");
  });
});
