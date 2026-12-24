/**
 * #814 — Session revocation must revoke the associated refresh-token family.
 *
 * Verifies that after `sessionService.revokeSession` is called, the refresh
 * token that was live at that moment can no longer be rotated.  Uses the same
 * in-memory Redis stub as refresh-token.service.test.ts so the test runs
 * without live infrastructure.
 *
 * Also covers the #818 refresh-chain collapse: after `refreshSession` moves
 * the session row onto a newly minted jti, revocation must blacklist that
 * current jti (not the stale login-time one).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
// ─── In-memory Redis stub ───────────────────────────────────────────────────
const store = new Map<string, string>();
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// ─── In-memory Redis stub ───────────────────────────────────────────────────

const store = new Map<string, string>();

vi.mock("../../src/config/redis.js", () => ({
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
vi.mock("../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
// ─── DB stub — returns a session row for the known sessionId ────────────────
const SESSION_ID = "session-aaa-111";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const TOKEN_ID = "jti-aaa-111";
// familyId is set after the refresh token is issued in each test
let sessionFamilyId: string | null = null;
// tokenId moves forward when refreshSession's UPDATE persists a new jti
let sessionTokenId = TOKEN_ID;

vi.mock("../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// ─── DB stub — returns a session row for the known sessionId ────────────────

const SESSION_ID = "session-aaa-111";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const TOKEN_ID = "jti-aaa-111";

// familyId is set after the refresh token is issued in each test
let sessionFamilyId: string | null = null;

vi.mock("../../src/config/database.js", () => ({
  db: {
    select: vi.fn().mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockImplementation(() => [
          {
            id: SESSION_ID,
            userId: USER_ID,
            tokenId: sessionTokenId,
            tokenId: TOKEN_ID,
            familyId: sessionFamilyId,
            revokedAt: null,
            deviceInfo: null,
            ipAddress: null,
            lastActive: new Date(),
            createdAt: new Date(),
          },
        ]),
      }),
    }),
    update: vi.fn().mockReturnValue({
      set: vi.fn().mockImplementation((patch: { tokenId?: string }) => {
        if (typeof patch?.tokenId === "string") {
          sessionTokenId = patch.tokenId;
        }
        return { where: vi.fn().mockResolvedValue(undefined) };
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue(undefined),
      }),
    }),
    insert: vi.fn().mockReturnValue({
      values: vi.fn().mockReturnValue({
        onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
      }),
    }),
  },
}));
// ─── Import after mocks are registered ──────────────────────────────────────

// ─── Import after mocks are registered ──────────────────────────────────────

import {
  issueRefreshToken,
  rotateRefreshToken,
} from "../../src/modules/auth/refresh-token.service.js";
import { SessionService } from "../../src/modules/auth/session.service.js";
import { UnauthorizedError } from "../../src/utils/errors.js";
const STELLAR_ADDRESS = "GREVOKETEST0000000000000000000000000000000000000000000";
describe("session revocation also revokes the refresh-token family (#814)", () => {
  let sessionService: SessionService;
  beforeEach(() => {
    store.clear();
    sessionFamilyId = null;
    sessionTokenId = TOKEN_ID;
    vi.clearAllMocks();
    sessionService = new SessionService();
  });

const STELLAR_ADDRESS = "GREVOKETEST0000000000000000000000000000000000000000000";

describe("session revocation also revokes the refresh-token family (#814)", () => {
  let sessionService: SessionService;

  beforeEach(() => {
    store.clear();
    sessionFamilyId = null;
    vi.clearAllMocks();
    sessionService = new SessionService();
  });

  it("revokeSession revokes the refresh family so rotation is rejected afterwards", async () => {
    // Issue a refresh token for this session (simulates login).
    const issued = await issueRefreshToken(USER_ID, STELLAR_ADDRESS);
    // Store the familyId so the DB stub returns it on the session row.
    sessionFamilyId = issued.familyId;
    // Revoke the session — this should also burn the refresh family.
    await sessionService.revokeSession(USER_ID, SESSION_ID);

    // Revoke the session — this should also burn the refresh family.
    await sessionService.revokeSession(USER_ID, SESSION_ID);

    // Attempting to rotate the refresh token that was live at revocation time
    // must now fail with an UnauthorizedError.
    await expect(rotateRefreshToken(issued.token)).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });

  it("revokeSession with null familyId does not throw (pre-migration sessions)", async () => {
    // sessionFamilyId remains null — simulates a row created before the
    // family_id column existed.
    await expect(
      sessionService.revokeSession(USER_ID, SESSION_ID),
    ).resolves.toBeUndefined();
  });

  it("revoked session's rotated token also fails after revocation", async () => {
    // Issue and rotate once so we have a second-generation token.
    const gen1 = await issueRefreshToken(USER_ID, STELLAR_ADDRESS);
    const { next: gen2 } = await rotateRefreshToken(gen1.token);
    // Store gen2's familyId (same family as gen1) on the session.
    sessionFamilyId = gen2.familyId;
    // Revoke the session while gen2 is the active token.
    await sessionService.revokeSession(USER_ID, SESSION_ID);

    // Store gen2's familyId (same family as gen1) on the session.
    sessionFamilyId = gen2.familyId;

    // Revoke the session while gen2 is the active token.
    await sessionService.revokeSession(USER_ID, SESSION_ID);

    // gen2 must no longer be rotatable.
    await expect(rotateRefreshToken(gen2.token)).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });
  it("after a refresh moved the row onto a new jti, revocation blacklists that current jti (#818)", async () => {
    const issued = await issueRefreshToken(USER_ID, STELLAR_ADDRESS);
    sessionFamilyId = issued.familyId;

    // Simulate the refresh flow: the minted access token gets a fresh jti and
    // the session row is moved onto it rather than duplicated.
    const { next } = await rotateRefreshToken(issued.token);
    await sessionService.refreshSession(
      next.familyId,
      "jti-after-refresh",
      null,
      null,
    );
    expect(sessionTokenId).toBe("jti-after-refresh");

    await sessionService.revokeSession(USER_ID, SESSION_ID);

    // The denylist entry the authGuard checks must carry the CURRENT jti.
    expect(store.get("jwt:revoked:jti-after-refresh")).toBe("1");
    expect(store.get(`jwt:revoked:${TOKEN_ID}`)).toBeUndefined();
    // And the family burn still holds.
    await expect(rotateRefreshToken(next.token)).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });
});
