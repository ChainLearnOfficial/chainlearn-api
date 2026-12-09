import { retry, handleType, ExponentialBackoff, type RetryPolicy } from "cockatiel";
import { logger } from "./logger.js";

export function isTransientError(err: Error): boolean {
  const name = err.name ?? "";
  const msg = err.message ?? "";

  if (name === "FetchError" || name === "HttpError" || name === "AbortError" || name === "TimeoutError") {
    return true;
  }
  if (
    msg.includes("ECONNREFUSED") ||
    msg.includes("ETIMEDOUT") ||
    msg.includes("ECONNRESET") ||
    msg.includes("ENOTFOUND") ||
    msg.includes("socket hang up") ||
    msg.includes("timed out") ||
    /too many requests/i.test(msg)
  ) {
    return true;
  }

  const statusMatch = msg.match(/\b(429|502|503|504)\b/);
  if (statusMatch) return true;

  return false;
}

export interface RetryPolicyOptions {
  maxAttempts?: number;
}

export function createTransientRetryPolicy(
  label: string,
  options: RetryPolicyOptions = {}
): RetryPolicy {
  return retry(
    handleType(Error, (err) => {
      if (isTransientError(err)) {
        logger.warn({ error: err.message }, `${label} call retrying after transient error`);
        return true;
      }
      return false;
    }),
    { backoff: new ExponentialBackoff(), maxAttempts: options.maxAttempts }
  );
}

export enum CircuitState {
  Closed = "Closed",
  Open = "Open",
  HalfOpen = "HalfOpen",
}

export class CircuitBreakerOpenError extends Error {
  constructor(message = "Circuit breaker is open") {
    super(message);
    this.name = "CircuitBreakerOpenError";
  }
}

export class TimeoutError extends Error {
  constructor(message = "Operation timed out") {
    super(message);
    this.name = "TimeoutError";
  }
}

export function isCircuitBreakerError(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current != null; depth++) {
    if (
      current instanceof CircuitBreakerOpenError ||
      current instanceof TimeoutError
    ) {
      return true;
    }
    if (current instanceof Error && "cause" in current) {
      current = (current as Error & { cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return false;
}

export interface CircuitBreaker {
  execute<T>(fn: () => Promise<T>): Promise<T>;
  getState(): CircuitState;
  reset(): void;
}

export interface CircuitBreakerOptions {
  label: string;
  threshold?: number;
  halfOpenAfterMs?: number;
}

export function createCircuitBreaker(options: CircuitBreakerOptions): CircuitBreaker {
  const { label, threshold = 5, halfOpenAfterMs = 30_000 } = options;

  let circuitState = CircuitState.Closed;
  let failureCount = 0;
  let lastFailureTime = 0;
  let halfOpenProbeInFlight = false;

  function recordSuccess(): void {
    failureCount = 0;
    halfOpenProbeInFlight = false;
    if (circuitState !== CircuitState.Closed) {
      logger.info({ label }, "Circuit breaker reset to closed");
      circuitState = CircuitState.Closed;
    }
  }

  function recordFailure(): void {
    failureCount++;
    lastFailureTime = Date.now();
    halfOpenProbeInFlight = false;

    if (failureCount >= threshold && circuitState === CircuitState.Closed) {
      circuitState = CircuitState.Open;
      logger.warn({ label }, "Circuit breaker opened after consecutive failures");
    }

    if (circuitState === CircuitState.HalfOpen) {
      circuitState = CircuitState.Open;
      logger.warn({ label }, "Circuit breaker re-opened after probe failure in HalfOpen state");
    }
  }

  function getState(): CircuitState {
    if (circuitState === CircuitState.Open) {
      if (Date.now() - lastFailureTime > halfOpenAfterMs) {
        circuitState = CircuitState.HalfOpen;
        logger.info({ label }, "Circuit breaker half-open — allowing probe request");
      }
    }
    return circuitState;
  }

  function reset(): void {
    circuitState = CircuitState.Closed;
    failureCount = 0;
    lastFailureTime = 0;
  }

  async function execute<T>(fn: () => Promise<T>): Promise<T> {
    const state = getState();

    if (state === CircuitState.Open) {
      throw new CircuitBreakerOpenError(`Circuit breaker is open for ${label}`);
    }

    if (state === CircuitState.HalfOpen) {
      if (halfOpenProbeInFlight) {
        throw new CircuitBreakerOpenError(`Circuit breaker is open for ${label}`);
      }
      halfOpenProbeInFlight = true;
    }

    try {
      const result = await fn();
      recordSuccess();
      return result;
    } catch (err) {
      // A half-open probe must re-open the circuit on any failure, transient
      // or not — otherwise a persistent non-transient error (e.g. a 400 from
      // a corrupted account) would let unlimited probes through.
      if (state === CircuitState.HalfOpen || (err instanceof Error && isTransientError(err))) {
        // recordFailure() itself logs when this pushes the circuit to Open
        // (threshold reached, or the HalfOpen probe failed); this warn
        // captures the underlying error for every failure, including the
        // ones below threshold that recordFailure() doesn't log on its own.
        logger.warn({ err, label, state }, "Circuit breaker recorded a failure");
        recordFailure();
      } else {
        halfOpenProbeInFlight = false;
      }
      throw err;
    }
  }

  return { execute, getState, reset };
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new TimeoutError(`Operation timed out after ${ms}ms`));
    }, ms);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}
