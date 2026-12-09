import AsyncLock from "async-lock";
import { AccountLockTimeoutError } from "./errors.js";
import { logger } from "./logger.js";
import { getRequestId } from "./request-context.js";
import { SIMULATE_TIMEOUT_MS } from "../stellar/resilience.js";

/**
 * Critical-section timing budget for Stellar account writes (#866):
 * - `simulateTransaction` in `invokeContract` is bounded by `SIMULATE_TIMEOUT_MS` (10s).
 * - `submitTransaction` in `StellarClient` is bounded by `WRITE_TIMEOUT_MS` (30s) per attempt.
 * - `invokeContract` retries up to `ACCOUNT_LOCK_MAX_ATTEMPTS` (3) times on `tx_bad_seq`.
 *
 * Worst-case single-holder duration = 3 * (10s + 30s) = 120s.
 * `ACCOUNT_LOCK_TIMEOUT_MS` is strictly greater than `ACCOUNT_LOCK_MAX_HOLD_MS`
 * (+15s headroom = 135s) so a queued caller does not fail spuriously while a
 * slow-but-successful holder completes its critical section.
 */
export { SIMULATE_TIMEOUT_MS };
export const SUBMIT_WRITE_TIMEOUT_MS = 30_000;
export const ACCOUNT_LOCK_MAX_ATTEMPTS = 3;
export const ACCOUNT_LOCK_MAX_HOLD_MS =
  ACCOUNT_LOCK_MAX_ATTEMPTS * (SIMULATE_TIMEOUT_MS + SUBMIT_WRITE_TIMEOUT_MS);
export const ACCOUNT_LOCK_TIMEOUT_MS = ACCOUNT_LOCK_MAX_HOLD_MS + 15_000;

const accountLock = new AsyncLock({
  timeout: ACCOUNT_LOCK_TIMEOUT_MS,
  maxPending: 50,
});

export async function withAccountLock<T>(
  accountId: string,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await accountLock.acquire(`account:${accountId}`, fn);
  } catch (err: unknown) {
    if (err instanceof Error && /timed out/i.test(err.message)) {
      logger.warn(
        {
          requestId: getRequestId(),
          accountId,
          timeoutMs: ACCOUNT_LOCK_TIMEOUT_MS,
        },
        "Stellar account lock acquisition timed out",
      );
      throw new AccountLockTimeoutError(accountId, ACCOUNT_LOCK_TIMEOUT_MS);
    }
    throw err;
  }
}
