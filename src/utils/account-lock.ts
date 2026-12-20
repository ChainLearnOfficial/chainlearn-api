import AsyncLock from "async-lock";
import { AppError } from "./errors.js";
import { logger } from "./logger.js";

// Worst-case critical section in invokeContract(): MAX_SEQ_RETRIES (3) *
// (SIMULATION_TIMEOUT_MS (10s) + WRITE_TIMEOUT_MS (30s)) = 120s.
// Queue-wait timeout is set strictly above that worst-case hold time (#866).
export const ACCOUNT_LOCK_TIMEOUT_MS = 130_000;

const accountLock = new AsyncLock({
  timeout: ACCOUNT_LOCK_TIMEOUT_MS,
  maxPending: 50,
});

export async function withAccountLock<T>(
  accountId: string,
  fn: () => Promise<T>
): Promise<T> {
  try {
    return await accountLock.acquire(`account:${accountId}`, fn);
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message.includes("async-lock timed out") ||
        err.message.includes("Too much pending tasks"))
    ) {
      logger.warn(
        { accountId, timeoutMs: ACCOUNT_LOCK_TIMEOUT_MS, err },
        "Account lock acquisition failed",
      );
      throw new AppError(
        "Stellar account is busy; please retry shortly",
        503,
        "ACCOUNT_LOCK_TIMEOUT",
      );
    }
    throw err;
  }
}
