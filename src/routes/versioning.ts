import type { FastifyInstance, FastifyRequest } from "fastify";
import { registerV1Routes } from "./v1/index.js";
import { responseEnvelope } from "../middleware/response-envelope.js";
import { deprecationHeader } from "../middleware/deprecation.js";

export interface VersionedRequest extends FastifyRequest {
  apiVersion: string;
}

export interface VersionDeprecationConfig {
  sunsetDate: string;
  deprecatedAt?: string | number | Date;
}

export interface VersionedRoutesOptions {
  v1Deprecation?: VersionDeprecationConfig;
}

export function cacheControlHeader(
  url: string,
  statusCode: number = 200,
): string | null {
  const pathname = url.split("?")[0];

  if (statusCode >= 400) {
    return "no-store";
  }

  if (pathname.startsWith("/api/v1/auth")) {
    return "no-store";
  }

  if (pathname === "/api/v1/courses" || pathname === "/api/v1/courses/") {
    return "public, max-age=30";
  }

  if (pathname.startsWith("/api/v1/users/me")) {
    return "private, max-age=60";
  }

  return null;
}

export async function registerVersionedRoutes(
  app: FastifyInstance,
  options?: VersionedRoutesOptions,
) {
  const envSunset = process.env.API_V1_SUNSET_DATE?.trim();
  const v1Deprecation =
    options?.v1Deprecation ??
    (envSunset
      ? {
          sunsetDate: envSunset,
          deprecatedAt: process.env.API_V1_DEPRECATED_AT?.trim() || undefined,
        }
      : undefined);

  const v1DeprecationHook = v1Deprecation
    ? deprecationHeader("v1", v1Deprecation.sunsetDate, v1Deprecation.deprecatedAt)
    : null;

  app.register(
    async function v1(app) {
      app.addHook("onRequest", async (request) => {
        (request as VersionedRequest).apiVersion = "v1";
      });
      if (v1DeprecationHook) {
        app.addHook("preHandler", v1DeprecationHook);
      }
      app.addHook("onSend", async (request, reply, payload) => {
        const header = cacheControlHeader(request.url, reply.statusCode);
        if (header && !reply.hasHeader("Cache-Control")) {
          reply.header("Cache-Control", header);
        }
        return payload;
      });
      app.addHook("onSend", responseEnvelope);
      await registerV1Routes(app);
    },
    { prefix: "/api/v1" },
  );
}
