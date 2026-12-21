import { redis } from "../config/redis.js";
import { logger } from "./logger.js";
import { auditLog } from "../audit/index.js";

/**
 * Per-account auth failure tracking and escalating lockout (#488).
 *
 * Uses a Redis sorted-set of failure timestamps for a genuine sliding window:
 * only failures within the most recent FAILURE_WINDOW_SECONDS count toward the
 * threshold.  Escalation level is stored in a separate key so that pacing
 * failures across window boundaries still increases lockout duration.
 */

const ATTEMPTS_PREFIX = "auth:attempts:";
/** Sliding window a failure count accumulates within. */
const FAILURE_WINDOW_SECONDS = 15 * 60;
/** Failures allowed within the window before the first lockout kicks in. */
const MAX_ATTEMPTS_BEFORE_LOCKOUT = 5;
/** Lockout duration doubles per escalation level, capped at MAX_LOCKOUT_SECONDS. */
const BASE_LOCKOUT_SECONDS = 30;
const MAX_LOCKOUT_SECONDS = 15 * 60;
/**
 * How long the escalation level survives without new failures.  Set longer than
 * the failure window so that pacing attacks across windows still escalate.
 */
const ESCALATION_TTL_SECONDS = FAILURE_WINDOW_SECONDS * 4;

function failuresKey(stellarAddress: string): string {
  return `${ATTEMPTS_PREFIX}${stellarAddress}:failures`;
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
 * Record a failed auth attempt for an address.  Failures are tracked in a
 * sorted set keyed by timestamp so that the window genuinely slides.  Once the
 * count within the window reaches MAX_ATTEMPTS_BEFORE_LOCKOUT, an escalating
 * lockout is applied.  The escalation level persists independently so that it
 * accumulates even when failures are spread across multiple windows.
 */
export async function recordAuthFailure(
  stellarAddress: string,
  context?: Record<string, unknown>,
): Promise<number> {
  const fKey = failuresKey(stellarAddress);
  const now = Date.now();
  const windowStart = now - FAILURE_WINDOW_SECONDS * 1000;

  // Add the current failure, prune entries outside the window, count, and
  // refresh the key's TTL — all in one round-trip.
  const pipeline = redis.pipeline();
  pipeline.zremrangebyscore(fKey, "-inf", windowStart);
  pipeline.zadd(fKey, now, `${now}:${Math.random().toString(36).slice(2, 8)}`);
  pipeline.zcard(fKey);
  pipeline.expire(fKey, FAILURE_WINDOW_SECONDS);
  const results = await pipeline.exec();

  // zcard result is the third command (index 2).
  const count = (results?.[2]?.[1] as number) ?? 0;

  if (count >= MAX_ATTEMPTS_BEFORE_LOCKOUT) {
    const eKey = escalationKey(stellarAddress);
    const escalation = await redis.incr(eKey);
    await redis.expire(eKey, ESCALATION_TTL_SECONDS);

    const lockoutSeconds = Math.min(
      BASE_LOCKOUT_SECONDS * 2 ** (escalation - 1),
      MAX_LOCKOUT_SECONDS,
    );
    await redis.setex(lockoutKey(stellarAddress), lockoutSeconds, "1");

    logger.warn(
      { stellarAddress, failedAttempts: count, lockoutSeconds, escalation, ...context },
      "Auth lockout triggered after repeated failed attempts",
    );
    await auditLog("auth.lockout_triggered", {
      stellarAddress,
      failedAttempts: count,
      lockoutSeconds,
      escalation,
      ...context,
    });
  }

  return count;
}

/** Clear an address's failure state and any active lockout, on successful auth. */
export async function clearAuthFailures(stellarAddress: string): Promise<void> {
  await redis.del(
    failuresKey(stellarAddress),
    lockoutKey(stellarAddress),
    escalationKey(stellarAddress),
  );
}
