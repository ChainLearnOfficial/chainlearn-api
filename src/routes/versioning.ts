import type { FastifyInstance, FastifyRequest } from "fastify";
import { registerV1Routes } from "./v1/index.js";
import { responseEnvelope } from "../middleware/response-envelope.js";

export interface VersionedRequest extends FastifyRequest {
  apiVersion: string;
}

const SENSITIVE_PRIVATE_PREFIXES = [
  "/api/v1/admin",
  "/api/v1/rewards",
  "/api/v1/quizzes",
  "/api/v1/credentials",
];

function isSensitivePrivateNamespace(pathname: string): boolean {
  return SENSITIVE_PRIVATE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function appendVaryHeader(
  existing: string | number | string[] | undefined,
  token: string,
): string {
  if (!existing) {
    return token;
  }
  const raw = Array.isArray(existing) ? existing.join(", ") : String(existing);
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.some((p) => p.toLowerCase() === token.toLowerCase())) {
    return parts.join(", ");
  }
  return [...parts, token].join(", ");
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

  if (pathname === "/api/v1/auth" || pathname.startsWith("/api/v1/auth/")) {
    return "no-store";
  }

  if (isSensitivePrivateNamespace(pathname)) {
    return "private, no-store";
  }

  if (pathname === "/api/v1/courses" || pathname === "/api/v1/courses/") {
    return "private, max-age=30";
  }

  if (pathname.startsWith("/api/v1/courses/")) {
    return "private, no-store";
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
        const pathname = request.url.split("?")[0];
        const isAuthenticated = Boolean(
          request.headers.authorization ||
            (request as FastifyRequest & { authUser?: unknown }).authUser,
        );
        const header = cacheControlHeader(
          request.url,
          reply.statusCode,
          isAuthenticated,
        );
        if (header && !reply.hasHeader("Cache-Control")) {
          reply.header("Cache-Control", header);
        }
        if (
          pathname === "/api/v1/courses" ||
          pathname.startsWith("/api/v1/courses/")
        ) {
          reply.header(
            "Vary",
            appendVaryHeader(reply.getHeader("Vary"), "Authorization"),
          );
        }
        return payload;
      });
      app.addHook("onSend", responseEnvelope);
      await registerV1Routes(app);
    },
    { prefix: "/api/v1" },
  );
}
