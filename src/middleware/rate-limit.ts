import type { FastifyRateLimitOptions, RateLimitOptions } from "@fastify/rate-limit";
import type { FastifyRequest } from "fastify";
import { config } from "../config/index.js";
import { auditLog } from "../audit/index.js";

// Verified subs are real user ids, but cap the derived key segment anyway so a
// pathological sub can never bloat store keys.
const SUB_KEY_MAX_LENGTH = 128;

/**
 * Extracts the JWT `sub` claim from the Authorization header, verifying the
 * token's signature with the server's JWT secret. @fastify/rate-limit
 * evaluates keyGenerator before route preHandlers, so request.authUser is
 * always undefined at that point and the header must be read directly.
 *
 * Signature verification is required here even though the value is only a
 * bucket key: trusting an unverified, client-supplied `sub` would let a
 * hostile client mint a fresh rate-limit bucket per request on any route the
 * global limiter covers. @fastify/jwt decorates the Fastify instance with a
 * synchronous `verify` (which honors key rotation through the wrapper
 * installed in server.ts), so the generator stays synchronous. This is still
 * not authorization — authGuard continues to perform the full user lookup and
 * validation for protected routes.
 */
function verifiedSubFromAuthorizationHeader(
  request: FastifyRequest,
): string | undefined {
  const authHeader = request.headers.authorization;
  if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
    return undefined;
  }
  const token = authHeader.slice(7);
  const parts = token.split(".");
  if (parts.length !== 3) {
    return undefined;
  }
  try {
    const payload = request.server.jwt.verify<{ sub?: unknown }>(token);
    const sub = payload?.sub;
    if (typeof sub === "string" && sub.length > 0) {
      return sub.slice(0, SUB_KEY_MAX_LENGTH);
    }
  } catch {
    // Bad signature, malformed payload, or expired token — fall back to IP.
  }
  return undefined;
}

/**
 * Bucket key for a limiter: the verified JWT `sub` when the request carries a
 * valid token, the request IP otherwise. The `u:`/`ip:` prefixes keep
 * user-derived keys from ever colliding with IP-derived ones (e.g. a sub
 * equal to an IP literal), and the per-limiter scope keeps one limiter's
 * counter from sharing a store entry with another limiter's counter — the
 * global limiter's traffic must not consume a user's claim/batch budget.
 */
function bucketKey(request: FastifyRequest, scope: string): string {
  const sub = verifiedSubFromAuthorizationHeader(request);
  return sub !== undefined
    ? `${scope}:u:${sub}`
    : `${scope}:ip:${request.ip}`;
}

const errorResponseBuilder = (
  _request: FastifyRequest,
  context: { after: number | string }
) => ({
  statusCode: 429,
  error: "Too Many Requests",
  message: `Rate limit exceeded. Retry after ${context.after}ms.`,
});

export function rateLimitOptions(): FastifyRateLimitOptions {
  return {
    max: config.RATE_LIMIT_MAX,
    timeWindow: config.RATE_LIMIT_WINDOW_MS,
    keyGenerator: (request: FastifyRequest) => bucketKey(request, "global"),
    errorResponseBuilder,
    onExceeded: (request: FastifyRequest) => {
      // authUser is not populated yet (rate limiting runs before preHandlers),
      // so attribute the exceeded limit via the same verified sub the bucket
      // was keyed on.
      auditLog("rate_limit.exceeded", {
        ip: request.ip,
        userId: verifiedSubFromAuthorizationHeader(request),
        url: request.url,
        method: request.method,
      }).catch(() => {});
    },
  };
}

// ─── Per-route overrides ────────────────────────────────────────────────────
// @fastify/rate-limit is registered globally; routes opt into stricter limits
// via `config: { rateLimit: <these> }`.

/**
 * Stricter limit for unauthenticated auth endpoints. Each challenge stores a
 * value in Redis, so an attacker hitting the global 100/min limit could
 * exhaust Redis memory. Key by the real TCP connection address — never a
 * proxy header — so an attacker cannot reset their bucket by spoofing
 * X-Forwarded-For or X-Real-IP.
 */
export const authRateLimit: RateLimitOptions = {
  max: 20,
  timeWindow: "5 minutes",
  keyGenerator: (request: FastifyRequest) =>
    (request.socket?.remoteAddress ?? request.ip) + ":auth",
  errorResponseBuilder,
};

/**
 * Stricter limit for reward claims, which trigger on-chain work. Key by
 * authenticated user id (falling back to IP) so one account can't spam claims.
 */
export const claimRateLimit: RateLimitOptions = {
  max: 10,
  timeWindow: "1 minute",
  keyGenerator: (request: FastifyRequest) => bucketKey(request, "claim"),
  errorResponseBuilder,
};

/**
 * Batch credential minting may trigger several sequential on-chain writes in
 * one request, so keep it tighter than ordinary API traffic.
 */
export const batchMintRateLimit: RateLimitOptions = {
  max: 5,
  timeWindow: "1 minute",
  keyGenerator: (request: FastifyRequest) => bucketKey(request, "mint"),
  errorResponseBuilder,
};

/**
 * Batch quiz generation (#308) can fan out into up to MAX_BATCH_GENERATE_MODULES
 * sequential AI service calls per request — each module's own per-module/hour
 * counter (assertGenerationAllowed) already caps the underlying AI load, but
 * this route-level limit additionally caps how often the batch endpoint
 * itself can be hit, mirroring batchMintRateLimit's rationale for other
 * multi-step endpoints.
 */
export const quizBatchGenerationRateLimit: RateLimitOptions = {
  max: 5,
  timeWindow: "1 minute",
  keyGenerator: (request: FastifyRequest) => bucketKey(request, "quiz-batch"),
  errorResponseBuilder,
};
