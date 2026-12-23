/**
 * #275 — HTTP-path coverage for the refresh flow.
 *
 * buildApp() can't be used here (pre-existing Fastify v5 `logger` vs
 * `loggerInstance` bug in src/server.ts breaks every e2e suite), so this
 * stands up a minimal Fastify app with the real @fastify/jwt plugin, the
 * real error handler and the real authRoutes, and drives it over
 * app.inject(). Redis and the SEP-10 verify step are stubbed; everything
 * from route → validation → controller → refresh-token.service is real.
 *
 * The equivalent full-stack assertions are also added to
 * tests/e2e/auth.test.ts for when that suite is unblocked.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyJwt from "@fastify/jwt";
import { Keypair } from "@stellar/stellar-sdk";

const store = new Map<string, string>();

vi.mock("../../../src/config/redis.js", () => ({
  redis: {
    setex: vi.fn(async (key: string, _ttl: number, value: string) => {
      store.set(key, value);
      return "OK";
    }),
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    getdel: vi.fn(async (key: string) => {
      const value = store.get(key) ?? null;
      store.delete(key);
      return value;
    }),
    // clearAuthFailures() (verify handler) deletes the per-IP failure counter.
    del: vi.fn(async (...keys: string[]) => {
      for (const key of keys) store.delete(key);
      return keys.length;
    }),
    eval: vi.fn(
      async (
        _script: string,
        _numKeys: number,
        activeKey: string,
        consumedKey: string,
        revokedPrefix: string,
        _ttl: string,
        nowStr: string,
      ) => {
        const now = Number(nowStr);
        const raw = store.get(activeKey);
        if (!raw) {
          const familyId = store.get(consumedKey);
          if (familyId) {
            store.set(`${revokedPrefix}${familyId}`, "1");
            return ["REUSED", familyId];
          }
          return ["MISSING", ""];
        }
        store.delete(activeKey);
        let record: { familyId?: string; expiresAt?: number };
        try {
          record = JSON.parse(raw);
        } catch {
          return ["CORRUPT", ""];
        }
        if (!record?.familyId) return ["CORRUPT", ""];
        if (store.has(`${revokedPrefix}${record.familyId}`)) {
          return ["REVOKED", record.familyId];
        }
        if ((record.expiresAt ?? 0) <= now) {
          return ["EXPIRED", record.familyId];
        }
        store.set(consumedKey, record.familyId);
        return ["OK", raw];
      },
    ),
  },
}));

const { findFirst } = vi.hoisted(() => ({ findFirst: vi.fn() }));
const { mockInsert, mockUpdate, insertChain, updateChain } = vi.hoisted(() => {
  const insertChain = {
    values: vi.fn().mockReturnThis(),
    onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
  };
  const updateChain = {
    set: vi.fn().mockReturnThis(),
    where: vi.fn().mockResolvedValue(undefined),
  };
  return {
    insertChain,
    updateChain,
    mockInsert: vi.fn(() => insertChain),
    mockUpdate: vi.fn(() => updateChain),
  };
});
vi.mock("../../../src/config/database.js", () => ({
  db: {
    query: { users: { findFirst } },
    insert: mockInsert,
    update: mockUpdate,
  },
}));

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("../../../src/modules/auth/auth.service.js", () => ({
  authService: { verifyChallenge: vi.fn() },
}));

import { authRoutes } from "../../../src/modules/auth/auth.routes.js";
import { registerErrorHandler } from "../../../src/middleware/error-handler.js";
import { authService } from "../../../src/modules/auth/auth.service.js";
import { sessions as sessionsTable } from "../../../src/database/schema.js";

const USER = {
  id: "33333333-3333-4333-8333-333333333333",
  // Valid Ed25519 Stellar public key — satisfies verifySchema's strkey checksum check.
  stellarAddress: Keypair.random().publicKey(),
  displayName: null,
  isNewUser: false,
};

const VERIFY_BODY = {
  stellarAddress: USER.stellarAddress,
  challengeId: "b2f6c271-11a3-4b92-b60d-8848db490a22",
  signedChallenge: "signed-challenge-envelope",
};

async function buildTestApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(fastifyJwt, {
    secret: "test-secret-key-that-is-at-least-64-characters-long-for-testing-only",
    sign: { expiresIn: "24h" },
  });
  registerErrorHandler(app);
  await app.register(authRoutes, { prefix: "/api/v1/auth" });
  await app.ready();
  return app;
}

describe("POST /api/v1/auth/refresh (#275)", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    store.clear();
    vi.clearAllMocks();
    vi.mocked(authService.verifyChallenge).mockResolvedValue({
      token: "",
      user: USER,
    });
    // authGuard (on /logout) re-fetches the user row.
    findFirst.mockResolvedValue({
      id: USER.id,
      stellarAddress: USER.stellarAddress,
      deletedAt: null,
      bannedAt: null,
    });
    app = await buildTestApp();
  });

  async function login(): Promise<{ token: string; refreshToken: string }> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify",
      payload: VERIFY_BODY,
    });
    if (res.statusCode !== 200) {
      throw new Error(`login failed (${res.statusCode}): ${res.payload}`);
    }
    expect(res.statusCode).toBe(200);
    return JSON.parse(res.payload).data;
  }

  it("verify issues an access token and a refresh token together", async () => {
    const data = await login();
    expect(typeof data.token).toBe("string");
    expect(data.token).toContain("."); // JWT: header.payload.signature
    expect(typeof data.refreshToken).toBe("string");
    expect(data.refreshToken.length).toBeGreaterThan(20);
  });

  it("refresh returns a new access token and rotates the refresh token", async () => {
    const first = await login();

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });

    expect(res.statusCode).toBe(200);
    const data = JSON.parse(res.payload).data;
    expect(typeof data.token).toBe("string");
    expect(data.token).toContain(".");
    expect(data.refreshToken).toBeTypeOf("string");
    expect(data.refreshToken).not.toBe(first.refreshToken);
  });

  it("repeated refreshes collapse into one session row instead of one row per jti (#818)", async () => {
    function decodeJwt(token: string): { jti?: string } {
      const payload = token.split(".")[1];
      return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    }

    const first = await login();

    // The login (verify) writes the session row — one insert carrying the
    // refresh familyId (the other insert belongs to the audit log). Every
    // later refresh must only UPDATE that row.
    const sessionInserts = mockInsert.mock.calls.filter(
      ([table]) => table === sessionsTable,
    );
    expect(sessionInserts).toHaveLength(1);

    const secondRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    expect(secondRes.statusCode).toBe(200);
    const secondData = JSON.parse(secondRes.payload).data;

    const thirdRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken: secondData.refreshToken },
    });
    expect(thirdRes.statusCode).toBe(200);
    const thirdData = JSON.parse(thirdRes.payload).data;

    // Two refreshes → two row updates onto the minted jtis…
    const sessionUpdates = mockUpdate.mock.calls.filter(
      ([table]) => table === sessionsTable,
    );
    expect(sessionUpdates).toHaveLength(2);
    const lastSetArg = updateChain.set.mock.calls.at(-1)?.[0] as {
      tokenId: string;
    };
    expect(lastSetArg.tokenId).toBe(decodeJwt(thirdData.token).jti);
    // …and never another sessions insert: the refresh chain stays one row.
    expect(mockInsert.mock.calls.filter(([t]) => t === sessionsTable)).toHaveLength(1);
  });

  it("a refresh token is single-use — replay is rejected", async () => {
    const first = await login();

    const ok = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    expect(ok.statusCode).toBe(200);

    const replay = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    expect(replay.statusCode).toBe(401);
  });

  it("replaying a rotated token revokes the whole family", async () => {
    const first = await login();

    const rotated = JSON.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/v1/auth/refresh",
          payload: { refreshToken: first.refreshToken },
        })
      ).payload,
    ).data;

    // Attacker replays the stolen original.
    await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });

    // The legitimate, never-used rotated token is now dead too.
    const afterBurn = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken: rotated.refreshToken },
    });
    expect(afterBurn.statusCode).toBe(401);
  });

  it("rejects an unknown refresh token with 401", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken: "not-a-real-token" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("rejects a missing refresh token with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: {},
    });
    expect(res.statusCode).toBe(400);
  });

  it("logout still works with only the Authorization header (no body)", async () => {
    const { token } = await login();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
  });

  it("logout with the refresh token kills that session's refresh family", async () => {
    const { token, refreshToken } = await login();

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { authorization: `Bearer ${token}` },
      payload: { refreshToken },
    });
    expect(res.statusCode).toBe(200);

    const afterLogout = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken },
    });
    expect(afterLogout.statusCode).toBe(401);
  });

  it("rejects refresh and burns the family for banned users", async () => {
    const { refreshToken } = await login();

    // Persistent (not Once): the async audit logger can also consume
    // findFirst calls, so a one-shot override races the refresh handler.
    findFirst.mockResolvedValue({
      id: USER.id,
      stellarAddress: USER.stellarAddress,
      deletedAt: null,
      bannedAt: new Date(),
    });

    const bannedRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken },
    });
    expect(bannedRes.statusCode).toBe(403);

    // Even if unbanned later, the refresh family was burned.
    findFirst.mockResolvedValue({
      id: USER.id,
      stellarAddress: USER.stellarAddress,
      deletedAt: null,
      bannedAt: null,
    });
    const retryRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken },
    });
    expect(retryRes.statusCode).toBe(401);
  });

  it("rejects refresh and burns the family for soft-deleted users", async () => {
    const { refreshToken } = await login();

    // Persistent (not Once): the async audit logger can also consume
    // findFirst calls, so a one-shot override races the refresh handler.
    findFirst.mockResolvedValue({
      id: USER.id,
      stellarAddress: USER.stellarAddress,
      deletedAt: new Date(),
      bannedAt: null,
    });

    const deletedRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken },
    });
    expect(deletedRes.statusCode).toBe(401);
  });
});
