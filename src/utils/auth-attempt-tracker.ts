import crypto from "node:crypto";
import { redis } from "../config/redis.js";
import { logger } from "./logger.js";
import { auditLog } from "../audit/index.js";

/**
 * Per-account auth failure tracking and escalating lockout (#488, #872).
 *
 * `authRateLimit` (src/middleware/rate-limit.ts) bounds requests per source IP;
 * this is the per-account complement so an attacker spreading attempts across
 * many IPs against one stellarAddress still hits progressive lockouts.
 *
 * Redis keys:
 * - `auth:attempts:{stellarAddress}:count` — ZSET of failure timestamps (ms)
 *   forming a true sliding window of FAILURE_WINDOW_SECONDS.
 * - `auth:attempts:{stellarAddress}:lockout` — active lockout marker with TTL.
 * - `auth:attempts:{stellarAddress}:escalation` — persistent lockout count
 *   that survives failure-window expiry (24h TTL, reset on successful auth) so
 *   pacing attacks just outside the 15-minute window still escalate lockout.
 */

const ATTEMPTS_PREFIX = "auth:attempts:";
/** Sliding window within which failed attempts accumulate. */
const FAILURE_WINDOW_SECONDS = 15 * 60;
/** Failures allowed within the sliding window before lockout triggers. */
const MAX_ATTEMPTS_BEFORE_LOCKOUT = 5;
/** Lockout duration doubles per lockout escalation, capped at MAX_LOCKOUT_SECONDS. */
const BASE_LOCKOUT_SECONDS = 30;
const MAX_LOCKOUT_SECONDS = 15 * 60;
/** How long lockout escalation history survives window resets without a successful login. */
const ESCALATION_TTL_SECONDS = 24 * 60 * 60;

function countKey(stellarAddress: string): string {
  return `${ATTEMPTS_PREFIX}${stellarAddress}:count`;
}

function lockoutKey(stellarAddress: string): string {
  return `${ATTEMPTS_PREFIX}${stellarAddress}:lockout`;
}

function escalationKey(stellarAddress: string): string {
  return `${ATTEMPTS_PREFIX}${stellarAddress}:escalation`;
}

export interface LockoutStatus {
  lockedOut: boolean;
  retryAfterSeconds?: number;
}

/** Check whether an address is currently locked out, without recording anything. */
export async function checkAuthLockout(stellarAddress: string): Promise<LockoutStatus> {
  const ttl = await redis.ttl(lockoutKey(stellarAddress));
  if (ttl > 0) {
    return { lockedOut: true, retryAfterSeconds: ttl };
  }
  return { lockedOut: false };
}

/**
 * Record a failed auth attempt in a ZSET sliding window. Once the failures
 * within the last FAILURE_WINDOW_SECONDS reach MAX_ATTEMPTS_BEFORE_LOCKOUT,
 * increments the persistent escalation counter and sets (or extends) a lockout
 * whose duration doubles on each escalation, capped at MAX_LOCKOUT_SECONDS.
 */
export async function recordAuthFailure(
  stellarAddress: string,
  context?: Record<string, unknown>,
): Promise<number> {
  const key = countKey(stellarAddress);
  const nowMs = Date.now();
  const windowStartMs = nowMs - FAILURE_WINDOW_SECONDS * 1000;
  const member = `${nowMs}:${crypto.randomUUID()}`;

  await redis.zremrangebyscore(key, "-inf", windowStartMs);
  await redis.zadd(key, nowMs, member);
  const count = await redis.zcard(key);
  await redis.expire(key, FAILURE_WINDOW_SECONDS);

  if (count >= MAX_ATTEMPTS_BEFORE_LOCKOUT) {
    const escKey = escalationKey(stellarAddress);
    const escalationLevel = await redis.incr(escKey);
    await redis.expire(escKey, ESCALATION_TTL_SECONDS);

    const excessAttempts = Math.max(0, escalationLevel - 1);
    const lockoutSeconds = Math.min(
      BASE_LOCKOUT_SECONDS * 2 ** excessAttempts,
      MAX_LOCKOUT_SECONDS,
    );
    await redis.setex(lockoutKey(stellarAddress), lockoutSeconds, "1");

    logger.warn(
      { stellarAddress, failedAttempts: count, escalationLevel, lockoutSeconds, ...context },
      "Auth lockout triggered after repeated failed attempts",
    );
    await auditLog("auth.lockout_triggered", {
      stellarAddress,
      failedAttempts: count,
      escalationLevel,
      lockoutSeconds,
      ...context,
    });
  }

  return count;
}

/** Clear an address's sliding window, escalation history, and active lockout on successful auth. */
export async function clearAuthFailures(stellarAddress: string): Promise<void> {
  await redis.del(
    countKey(stellarAddress),
    lockoutKey(stellarAddress),
    escalationKey(stellarAddress),
  );
}
