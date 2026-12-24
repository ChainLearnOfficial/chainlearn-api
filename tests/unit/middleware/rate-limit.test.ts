import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../src/config/index.js", () => ({
  config: {
    RATE_LIMIT_MAX: 100,
    RATE_LIMIT_WINDOW_MS: 60000,
  },
}));

vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

import Fastify from "fastify";
import jwtPlugin from "@fastify/jwt";
import rateLimitPlugin from "@fastify/rate-limit";
import {
  rateLimitOptions,
  authRateLimit,
  claimRateLimit,
  batchMintRateLimit,
  quizBatchGenerationRateLimit,
} from "../../../src/middleware/rate-limit.js";
import { auditLog } from "../../../src/audit/index.js";

// `@fastify/rate-limit` types `rateLimitOptions()` as the user-augmentable — and
// by default empty — `FastifyRateLimitOptions` interface, so the fields under
// test are invisible to the type checker. Widen to the surface exercised here.
const rateLimitOptionsUnderTest = () =>
  rateLimitOptions() as unknown as {
    max: number;
    timeWindow: number;
    keyGenerator: (request: any) => string;
    errorResponseBuilder: (request: any, context: any) => object;
    onExceeded: (request: any) => void;
  };

/**
 * Minimal synchronous JWT shape: three dot-separated segments whose payload
 * carries the given sub. Verification is delegated to the fake server below,
 * which decides whether the signature is trusted.
 */
function makeToken(sub: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub, iat: 1700000000 })).toString("base64url");
  const sig = Buffer.from("sig").toString("base64url");
  return `${header}.${payload}.${sig}`;
}

/**
 * Fake Fastify request whose `server.jwt.verify` returns the payload for a
 * trusted signature and throws for a forged one, mirroring @fastify/jwt's
 * synchronous instance-level verify that the keyGenerator relies on.
 */
function fakeRequest(opts: {
  authorization?: string;
  ip?: string;
  forged?: boolean;
}): any {
  const authorization = opts.authorization;
  let sub: string | undefined;
  if (authorization?.startsWith("Bearer ")) {
    try {
      const payloadSegment = authorization.slice(7).split(".")[1] ?? "";
      sub = (
        JSON.parse(Buffer.from(payloadSegment, "base64url").toString("utf8")) as {
          sub?: string;
        }
      ).sub;
    } catch {
      sub = undefined;
    }
  }
  return {
    headers: authorization === undefined ? {} : { authorization },
    ip: opts.ip ?? "192.0.2.10",
    url: "/ping",
    method: "GET",
    server: {
      jwt: {
        verify: (_token: string) => {
          if (opts.forged) {
            throw new Error("invalid signature");
          }
          return { sub };
        },
      },
    },
  };
}

const validBearer = (sub: string) => `Bearer ${makeToken(sub)}`;

describe("Rate Limit Middleware", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("rateLimitOptions", () => {
    it("should return default rate limit config", () => {
      const options = rateLimitOptionsUnderTest();

      expect(options.max).toBe(100);
      expect(options.timeWindow).toBe(60000);
      expect(options.keyGenerator).toBeDefined();
      expect(options.errorResponseBuilder).toBeDefined();
    });

    it("should generate key from verified JWT sub claim in Authorization header", () => {
      const options = rateLimitOptionsUnderTest();

      const key = options.keyGenerator!(fakeRequest({ authorization: validBearer("user-123") }));

      expect(key).toBe("global:u:user-123");
    });

    it("should fall back to a namespaced IP key when no Authorization header is present", () => {
      const options = rateLimitOptionsUnderTest();

      const key = options.keyGenerator!(fakeRequest({ ip: "192.168.1.1" }));

      expect(key).toBe("global:ip:192.168.1.1");
    });

    it("should fall back to IP when the token's signature does not verify (forged sub)", () => {
      const options = rateLimitOptionsUnderTest();

      const key = options.keyGenerator!(
        fakeRequest({ authorization: validBearer("forged-sub"), forged: true, ip: "192.168.1.1" }),
      );

      expect(key).toBe("global:ip:192.168.1.1");
    });

    it("should cap the user-derived key segment", () => {
      const options = rateLimitOptionsUnderTest();
      const longSub = "x".repeat(300);

      const key = options.keyGenerator!(fakeRequest({ authorization: validBearer(longSub) }));

      expect(key).toBe(`global:u:${"x".repeat(128)}`);
    });

    it("should build error response", () => {
      const options = rateLimitOptionsUnderTest();
      const context = { after: 5000 };

      const response = options.errorResponseBuilder!({}, context);

      expect(response).toEqual({
        statusCode: 429,
        error: "Too Many Requests",
        message: "Rate limit exceeded. Retry after 5000ms.",
      });
    });

    it("should attribute exceeded limits to the verified sub, not authUser", async () => {
      const options = rateLimitOptionsUnderTest();
      const request = fakeRequest({ authorization: validBearer("user-123"), ip: "10.0.0.1" });

      options.onExceeded!(request);
      await Promise.resolve();

      expect(auditLog).toHaveBeenCalledWith("rate_limit.exceeded", {
        ip: "10.0.0.1",
        userId: "user-123",
        url: "/ping",
        method: "GET",
      });
    });
  });

  describe("authRateLimit", () => {
    it("should have stricter limits for auth endpoints", () => {
      expect(authRateLimit.max).toBe(20);
      expect(authRateLimit.timeWindow).toBe("5 minutes");
    });

    it("should use IP as key for unauthenticated endpoints", () => {
      const mockRequest: any = { ip: "10.0.0.1" };

      const key = authRateLimit.keyGenerator!(mockRequest);

      expect(key).toBe("10.0.0.1:auth");
    });
  });

  // ─── Shared-IP / per-user keying ────────────────────────────────────────────
  // Two requests from the same IP but with different (verified) JWT payloads
  // must produce different bucket keys so users behind one NAT cannot exhaust
  // each other's quota — and each limiter's key must be scoped so one
  // limiter's counter never collides with another's in the shared store.

  describe("shared-IP scenario: different authenticated users get different keys", () => {
    const sharedIp = "203.0.113.5";
    const userA = fakeRequest({ authorization: validBearer("user-aaa"), ip: sharedIp });
    const userB = fakeRequest({ authorization: validBearer("user-bbb"), ip: sharedIp });

    it("rateLimitOptions keyGenerator separates buckets by JWT sub", () => {
      const options = rateLimitOptionsUnderTest();

      expect(options.keyGenerator!(userA)).toBe("global:u:user-aaa");
      expect(options.keyGenerator!(userB)).toBe("global:u:user-bbb");
      expect(options.keyGenerator!(userA)).not.toBe(options.keyGenerator!(userB));
    });

    it("claimRateLimit keyGenerator separates buckets by JWT sub in its own scope", () => {
      const generator = claimRateLimit.keyGenerator as (r: any) => string;

      expect(generator(userA)).toBe("claim:u:user-aaa");
      expect(generator(userB)).toBe("claim:u:user-bbb");
    });

    it("batchMintRateLimit keyGenerator separates buckets by JWT sub in its own scope", () => {
      const generator = batchMintRateLimit.keyGenerator as (r: any) => string;

      expect(generator(userA)).toBe("mint:u:user-aaa");
      expect(generator(userB)).toBe("mint:u:user-bbb");
    });

    it("quizBatchGenerationRateLimit keyGenerator separates buckets by JWT sub in its own scope", () => {
      const generator = quizBatchGenerationRateLimit.keyGenerator as (r: any) => string;

      expect(generator(userA)).toBe("quiz-batch:u:user-aaa");
      expect(generator(userB)).toBe("quiz-batch:u:user-bbb");
    });

    it("limiter keys never collide across limiters for the same user or IP", () => {
      const options = rateLimitOptionsUnderTest();
      const keys = new Set<string>([
        options.keyGenerator!(userA),
        (claimRateLimit.keyGenerator as (r: any) => string)(userA),
        (batchMintRateLimit.keyGenerator as (r: any) => string)(userA),
        (quizBatchGenerationRateLimit.keyGenerator as (r: any) => string)(userA),
      ]);
      const unauthIp = fakeRequest({ ip: sharedIp });
      for (const generator of [
        options.keyGenerator!,
        claimRateLimit.keyGenerator as (r: any) => string,
        batchMintRateLimit.keyGenerator as (r: any) => string,
        quizBatchGenerationRateLimit.keyGenerator as (r: any) => string,
      ]) {
        keys.add(generator(unauthIp));
      }

      expect(keys.size).toBe(8);
    });
  });

  // ─── Unauthenticated fall-back ───────────────────────────────────────────────
  // Requests with no Authorization header must still be limited, keyed by IP,
  // under each limiter's own scope.

  describe("unauthenticated scenario: no Authorization header falls back to IP", () => {
    const ip = "198.51.100.42";
    const unauthReq = () => fakeRequest({ ip });

    it("rateLimitOptions keyGenerator returns scoped IP key", () => {
      expect(rateLimitOptionsUnderTest().keyGenerator!(unauthReq())).toBe(`global:ip:${ip}`);
    });

    it("claimRateLimit keyGenerator returns scoped IP key", () => {
      expect((claimRateLimit.keyGenerator as (r: any) => string)(unauthReq())).toBe(`claim:ip:${ip}`);
    });

    it("batchMintRateLimit keyGenerator returns scoped IP key", () => {
      expect((batchMintRateLimit.keyGenerator as (r: any) => string)(unauthReq())).toBe(`mint:ip:${ip}`);
    });

    it("quizBatchGenerationRateLimit keyGenerator returns scoped IP key", () => {
      expect((quizBatchGenerationRateLimit.keyGenerator as (r: any) => string)(unauthReq())).toBe(
        `quiz-batch:ip:${ip}`,
      );
    });
  });

  // ─── Edge cases ──────────────────────────────────────────────────────────────

  describe("edge cases", () => {
    it("falls back to IP when Authorization is not a Bearer token", () => {
      const options = rateLimitOptionsUnderTest();
      const req = fakeRequest({ authorization: "Basic dXNlcjpwYXNz", ip: "10.0.0.1" });

      expect(options.keyGenerator!(req)).toBe("global:ip:10.0.0.1");
    });

    it("falls back to IP when JWT is malformed (wrong segment count)", () => {
      const options = rateLimitOptionsUnderTest();
      const req = fakeRequest({
        authorization: "Bearer not.a.valid.jwt.here",
        ip: "10.0.0.1",
      });

      expect(options.keyGenerator!(req)).toBe("global:ip:10.0.0.1");
    });

    it("falls back to IP when the verified JWT payload has no sub", () => {
      const options = rateLimitOptionsUnderTest();
      const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
      const payload = Buffer.from(JSON.stringify({ iat: 1700000000 })).toString("base64url");
      const req = fakeRequest({
        authorization: `Bearer ${header}.${payload}.sig`,
        ip: "10.0.0.1",
      });

      expect(options.keyGenerator!(req)).toBe("global:ip:10.0.0.1");
    });
  });
});

// ─── Plugin-level behavior ─────────────────────────────────────────────────────
// Register @fastify/jwt and @fastify/rate-limit exactly as src/server.ts does
// (default hook — i.e. before preHandlers) and drive real requests through the
// injected app. Only `max` is shrunk so a bucket can be exhausted observably;
// the keyGenerator under test is the production one.

const JWT_TEST_SECRET =
  "integration-test-secret-that-is-long-enough-for-hs256-signing";
const FORGED_SECRET = "a-completely-different-secret-of-the-same-rough-length";

async function buildApp(opts?: { forgedSecret?: boolean; claimMax?: number }) {
  const app = Fastify();
  await app.register(jwtPlugin, {
    secret: opts?.forgedSecret ? FORGED_SECRET : JWT_TEST_SECRET,
    sign: { expiresIn: "24h" },
  });
  await app.register(
    rateLimitPlugin,
    Object.assign(rateLimitOptions(), { max: 3, timeWindow: 60000 }) as any,
  );
  app.get("/ping", async () => ({ ok: true }));
  app.get(
    "/claim",
    {
      config: {
        rateLimit: {
          max: opts?.claimMax ?? 2,
          timeWindow: claimRateLimit.timeWindow,
          keyGenerator: claimRateLimit.keyGenerator,
        } as any,
      },
    },
    async () => ({ ok: true }),
  );
  return app;
}

/** Token carrying `sub`, signed with the app's real secret. */
async function signUserToken(app: Fastify, sub: string): Promise<string> {
  return app.jwt.sign({ sub, stellarAddress: "GTEST" });
}

/** Token whose payload names `sub` but whose signature is garbage. */
function forgedBearer(sub: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub, iat: 1700000000 })).toString("base64url");
  const sig = Buffer.from("not-a-real-signature").toString("base64url");
  return `Bearer ${header}.${payload}.${sig}`;
}

describe("rate-limit plugin integration", () => {
  it("gives two authenticated users behind the same IP independent buckets", async () => {
    const app = await buildApp();
    const tokenA = await signUserToken(app, "user-aaa");
    const tokenB = await signUserToken(app, "user-bbb");

    // Same injected client IP for every request; only the bearer differs.
    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({ method: "GET", url: "/ping", headers: { authorization: `Bearer ${tokenA}` } });
      expect(res.statusCode).toBe(200);
    }
    // Fourth request for user A trips the global bucket…
    const fourth = await app.inject({ method: "GET", url: "/ping", headers: { authorization: `Bearer ${tokenA}` } });
    expect(fourth.statusCode).toBe(429);
    // …while user B, on the same IP, is untouched.
    const firstB = await app.inject({ method: "GET", url: "/ping", headers: { authorization: `Bearer ${tokenB}` } });
    expect(firstB.statusCode).toBe(200);

    await app.close();
  });

  it("still limits unauthenticated requests from that IP", async () => {
    const app = await buildApp();

    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({ method: "GET", url: "/ping" });
      expect(res.statusCode).toBe(200);
    }
    const fourth = await app.inject({ method: "GET", url: "/ping" });
    expect(fourth.statusCode).toBe(429);

    await app.close();
  });

  it("treats a forged bearer token as unauthenticated, keyed by IP", async () => {
    const app = await buildApp();

    // Exhaust the IP bucket with unauthenticated requests.
    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({ method: "GET", url: "/ping" });
      expect(res.statusCode).toBe(200);
    }
    // A bearer whose sub never verified must NOT mint a fresh bucket: it lands
    // in the already-exhausted IP bucket and is rejected.
    const forged = await app.inject({
      method: "GET",
      url: "/ping",
      headers: { authorization: forgedBearer("attacker-chosen-sub") },
    });
    expect(forged.statusCode).toBe(429);

    await app.close();
  });

  it("enforces the claim limiter per user and independently of global traffic", async () => {
    const app = await buildApp();
    const tokenA = await signUserToken(app, "user-aaa");
    const tokenB = await signUserToken(app, "user-bbb");
    const authA = { authorization: `Bearer ${tokenA}` };
    const authB = { authorization: `Bearer ${tokenB}` };

    // Fill user A's global bucket with /ping traffic (still under max: 3).
    for (let i = 0; i < 3; i += 1) {
      expect((await app.inject({ method: "GET", url: "/ping", headers: authA })).statusCode).toBe(200);
    }
    // The claim route's stricter bucket is scoped separately from the global
    // one, so those /ping requests have not consumed user A's claim budget.
    expect((await app.inject({ method: "GET", url: "/claim", headers: authA })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/claim", headers: authA })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/claim", headers: authA })).statusCode).toBe(429);
    // User B keeps a full claim budget from the same IP.
    expect((await app.inject({ method: "GET", url: "/claim", headers: authB })).statusCode).toBe(200);

    await app.close();
  });
});
