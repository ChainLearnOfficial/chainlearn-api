import type { FastifyInstance, FastifyRequest } from "fastify";
import { registerV1Routes } from "./v1/index.js";
import { responseEnvelope } from "../middleware/response-envelope.js";

export interface VersionedRequest extends FastifyRequest {
  apiVersion: string;
}

export function cacheControlHeader(
  url: string,
  statusCode: number = 200,
  isAuthenticated: boolean = false,
): string | null {
  const pathname = url.split("?")[0];

  if (statusCode >= 400) {
    return "no-store";
  }

  if (pathname.startsWith("/api/v1/auth")) {
    return "no-store";
  }

  if (
    pathname.startsWith("/api/v1/admin") ||
    pathname.startsWith("/api/v1/rewards") ||
    pathname.startsWith("/api/v1/quizzes") ||
    pathname.startsWith("/api/v1/credentials")
  ) {
    return "private, no-store";
  }

  if (pathname === "/api/v1/courses" || pathname === "/api/v1/courses/") {
    return isAuthenticated ? "private, max-age=30" : "public, max-age=30";
  }

  if (pathname.startsWith("/api/v1/users/me")) {
    return "private, max-age=60";
  }

  if (isAuthenticated) {
    return "private, no-store";
  }

  return null;
}

export async function registerVersionedRoutes(app: FastifyInstance) {
  app.register(
    async function v1(app) {
      app.addHook("onRequest", async (request) => {
        (request as VersionedRequest).apiVersion = "v1";
      });
      app.addHook("onSend", async (request, reply, payload) => {
        const isAuthenticated = Boolean(
          request.headers.authorization ||
            (request as { authUser?: unknown }).authUser,
        );
        const header = cacheControlHeader(
          request.url,
          reply.statusCode,
          isAuthenticated,
        );
        if (header && !reply.hasHeader("Cache-Control")) {
          reply.header("Cache-Control", header);
        }
        const pathname = request.url.split("?")[0];
        if (
          (pathname === "/api/v1/courses" || pathname === "/api/v1/courses/") &&
          !reply.hasHeader("Vary")
        ) {
          reply.header("Vary", "Authorization");
        }
        return payload;
      });
      app.addHook("onSend", responseEnvelope);
      await registerV1Routes(app);
    },
    { prefix: "/api/v1" },
  );
}
