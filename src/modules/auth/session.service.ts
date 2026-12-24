import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { db } from "../../config/database.js";
import { sessions } from "../../database/schema.js";
import { NotFoundError } from "../../utils/errors.js";
import { revokeToken } from "../../middleware/auth.js";
import {
  REFRESH_TOKEN_TTL_SECONDS,
  revokeRefreshFamily,
} from "./refresh-token.service.js";
import { redis } from "../../config/redis.js";
import { revokeRefreshFamily } from "./refresh-token.service.js";
import { logger } from "../../utils/logger.js";

// Must cover the longest a session's JWT can still be valid, so a revoked
// session's token is blacklisted for at least as long as it could have
// otherwise been presented. Matches auth.controller.ts's ACCESS_TOKEN_EXPIRES_IN.
const JWT_TTL_SECONDS = 24 * 60 * 60;

// A session row is only meaningful while its token lineage can still be
// presented: the refresh-token TTL bounds how long a family can keep
// producing new access tokens, so a row whose `lastActive` is older than
// that is effectively dead even if it was never revoked. Also drives the
// session-pruning job (#818).
export const SESSION_TTL_MS = REFRESH_TOKEN_TTL_SECONDS * 1000;

/** `lastActive` writes are throttled to at most one per token per window (#818). */
const LAST_ACTIVE_WRITE_WINDOW_SECONDS = 5 * 60;

// Redis marker whose presence means "we already persisted lastActive for this
// token within the throttle window". Keyed by tokenId, expiring with the
// window so no cleanup is needed.
const LAST_ACTIVE_THROTTLE_PREFIX = "session:last-active:";

export interface SessionSummary {
  id: string;
  deviceInfo: string | null;
  ipAddress: string | null;
  lastActive: Date;
  createdAt: Date;
  /** True when this row corresponds to the token used for the current request. */
  current: boolean;
}

export class SessionService {
  /**
   * Upserts the session row for the given token (jti). Called from
   * authGuard on authenticated requests and from the login flow (with the
   * refresh family) so `lastActive` stays current — but only when the last
   * write for this token is more than 5 minutes stale (#818); a Redis
   * marker gates the write so the hot path performs no DB write at all
   * within the window. Best-effort — a tracking failure must not fail the
   * request itself.
   */
  async track(
    userId: string,
    tokenId: string,
    deviceInfo: string | null,
    ipAddress: string | null,
    familyId: string | null = null,
  ): Promise<void> {
    try {
      const throttleKey = `${LAST_ACTIVE_THROTTLE_PREFIX}${tokenId}`;
      if (await redis.get(throttleKey)) {
        return;
      }

      await db
        .insert(sessions)
        .values({ userId, tokenId, deviceInfo, ipAddress, familyId })
        .onConflictDoUpdate({
          target: sessions.tokenId,
          set: { lastActive: new Date(), deviceInfo, ipAddress },
        });

      await redis.setex(
        throttleKey,
        LAST_ACTIVE_WRITE_WINDOW_SECONDS,
        "1",
      );
    } catch (err) {
      logger.warn({ err, userId }, "Failed to track session");
    }
  }

  /**
   * Collapses a refresh chain into the session row minted at login (#818):
   * instead of letting the next authenticated request insert a brand-new row
   * for the freshly minted jti, move the existing row for the refresh family
   * onto that jti. One login therefore keeps exactly one session row across
   * any number of refreshes. Also keeps `tokenId` pointing at the live jti so
   * revokeSession blacklists the token that is actually in circulation.
   * Best-effort — failure must not fail the refresh response.
   */
  async refreshSession(
    familyId: string,
    tokenId: string,
    deviceInfo: string | null,
    ipAddress: string | null,
  ): Promise<void> {
    try {
      await db
        .update(sessions)
        .set({ tokenId, lastActive: new Date(), deviceInfo, ipAddress })
        .where(and(eq(sessions.familyId, familyId), isNull(sessions.revokedAt)));
    } catch (err) {
      logger.warn({ err, familyId }, "Failed to refresh session token");
    }
  }

  /**
   * Lists the caller's active sessions, most recently active first. A row
   * counts as active only while it is unrevoked and its `lastActive` is
   * within the token TTL — long-idle rows are effectively dead (#818).
   */
  async listSessions(userId: string, currentTokenId?: string): Promise<SessionSummary[]> {
    const aliveSince = new Date(Date.now() - SESSION_TTL_MS);
    const rows = await db
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          isNull(sessions.revokedAt),
          gt(sessions.lastActive, aliveSince),
        ),
      )
      .orderBy(desc(sessions.lastActive));

    return rows.map((row) => ({
      id: row.id,
      deviceInfo: row.deviceInfo,
      ipAddress: row.ipAddress,
      lastActive: row.lastActive,
      createdAt: row.createdAt,
      current: row.tokenId === currentTokenId,
    }));
  }

  /**
   * Revoke a single session owned by `userId`. Marks the row revoked and
   * blacklists its token immediately (via the same Redis denylist authGuard
   * checks), so the session cannot be used again even though its JWT
   * hasn't naturally expired yet.
   *
   * Also revokes the refresh-token family associated with the session (#814),
   * matching the behavior of the logout flow. If `familyId` is null (session
   * created before this column was added), the family revocation is skipped
   * gracefully.
   */
  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const [session] = await db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)));

    if (!session || session.revokedAt) {
      throw new NotFoundError("Session");
    }

    await db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(eq(sessions.id, sessionId));

    await revokeToken(session.tokenId, JWT_TTL_SECONDS);

    if (session.familyId) {
      await revokeRefreshFamily(session.familyId, "session-revoked");
    }

    logger.info({ userId, sessionId }, "Session revoked");
  }
}

export const sessionService = new SessionService();
