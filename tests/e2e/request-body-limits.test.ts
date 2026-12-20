import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/server.js";
import { config } from "../../src/config/index.js";
import { ROUTE_BODY_LIMITS } from "../../src/config/route-body-limits.js";

describe("Request body limits", () => {
  let app: FastifyInstance;
  const globalLimit = config.REQUEST_BODY_LIMIT_BYTES;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("should return 413 with expected and actual sizes for oversized JSON", async () => {
    const payload = JSON.stringify({
      stellarAddress: "G".repeat(1_100_000),
    });
    const requestId = "body-limit-global-test";

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/challenge",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload).toString(),
        "x-request-id": requestId,
      },
      payload,
    });

    expect(response.statusCode).toBe(413);
    const body = JSON.parse(response.payload);
    expect(body).toEqual({
      statusCode: 413,
      error: "PAYLOAD_TOO_LARGE",
      message: "Request body is too large",
      details: {
        expectedSize: globalLimit,
        actualSize: Buffer.byteLength(payload),
      },
    });
    expect(body.error).toBe("PAYLOAD_TOO_LARGE");
    expect(body.details.expectedSize).toBe(globalLimit);
    expect(body.details.actualSize).toBeGreaterThan(globalLimit);
    expect(response.headers["x-request-id"]).toBe(requestId);
  });

  it("should reject a second route when it exceeds the global body limit", async () => {
    const payload = JSON.stringify({
      unknownField: "x".repeat(globalLimit),
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload).toString(),
      },
      payload,
    });

    expect(response.statusCode).toBe(413);
    const body = JSON.parse(response.payload);
    expect(body.statusCode).toBe(413);
    expect(body.error).toBe("PAYLOAD_TOO_LARGE");
    expect(body.details.expectedSize).toBe(globalLimit);
    expect(body.details.actualSize).toBeGreaterThan(globalLimit);
  });

  // #484 — routes with a tighter-than-global bodyLimit report *that* route's
  // limit as expectedSize, not the 1 MB global fallback.
  it("should enforce the profile update route's 10KB limit, not the global 1MB one", async () => {
    const token = app.jwt.sign({
      sub: "00000000-0000-0000-0000-000000000001",
      stellarAddress:
        "GALICE0000000000000000000000000000000000000000000000000000000",
    });
    const payload = JSON.stringify({ background: "x".repeat(20_000) });

    const response = await app.inject({
      method: "PUT",
      url: "/api/v1/users/me",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload).toString(),
        authorization: `Bearer ${token}`,
      },
      payload,
    });

    expect(response.statusCode).toBe(413);
    const body = JSON.parse(response.payload);
    expect(body.error).toBe("PAYLOAD_TOO_LARGE");
    expect(body.details.expectedSize).toBe(ROUTE_BODY_LIMITS.profileUpdate);
    expect(body.details.actualSize).toBe(Buffer.byteLength(payload));
  });

  it("should enforce the webhook create route's 10KB limit", async () => {
    const payload = JSON.stringify({
      url: "https://example.com/webhook",
      events: ["course.completed"],
      secret: "x".repeat(20_000),
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/admin/webhooks",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload).toString(),
      },
      payload,
    });

    expect(response.statusCode).toBe(413);
    const body = JSON.parse(response.payload);
    expect(body.statusCode).toBe(413);
    expect(body.error).toBe("PAYLOAD_TOO_LARGE");
    expect(body.message).toBe("Request body is too large");
    expect(body.details.expectedSize).toBe(ROUTE_BODY_LIMITS.webhookCreate);
    expect(body.details.actualSize).toBe(Buffer.byteLength(payload));
  });

  it("should enforce the quiz authoring route's 100KB limit", async () => {
    const payload = JSON.stringify({
      questions: [
        {
          id: "question-1",
          text: "x".repeat(150_000),
        },
      ],
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/admin/courses/00000000-0000-4000-8000-000000000001/modules/00000000-0000-4000-8000-000000000002/quizzes",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload).toString(),
      },
      payload,
    });

    expect(response.statusCode).toBe(413);
    const body = JSON.parse(response.payload);
    expect(body.statusCode).toBe(413);
    expect(body.error).toBe("PAYLOAD_TOO_LARGE");
    expect(body.details.expectedSize).toBe(ROUTE_BODY_LIMITS.quizAuthoring);
    expect(body.details.actualSize).toBe(Buffer.byteLength(payload));
  });

  it("should distinguish route limits from the global limit", async () => {
    const routePayload = JSON.stringify({ background: "x".repeat(20_000) });
    const token = app.jwt.sign({
      sub: "00000000-0000-0000-0000-000000000001",
      stellarAddress:
        "GALICE0000000000000000000000000000000000000000000000000000000",
    });

    const routeResponse = await app.inject({
      method: "PUT",
      url: "/api/v1/users/me",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(routePayload).toString(),
        authorization: `Bearer ${token}`,
      },
      payload: routePayload,
    });

    expect(routeResponse.statusCode).toBe(413);
    expect(JSON.parse(routeResponse.payload).details.expectedSize).toBe(
      ROUTE_BODY_LIMITS.profileUpdate,
    );

    const globalPayload = JSON.stringify({
      unknownField: "x".repeat(globalLimit),
    });
    const globalResponse = await app.inject({
      method: "POST",
      url: "/api/v1/auth/challenge",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(globalPayload).toString(),
      },
      payload: globalPayload,
    });

    expect(globalResponse.statusCode).toBe(413);
    expect(JSON.parse(globalResponse.payload).details.expectedSize).toBe(globalLimit);
  });
});
