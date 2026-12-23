import { lt } from "drizzle-orm";
import { db } from "../config/database.js";
import { sessions } from "../database/schema.js";
import { SESSION_TTL_MS } from "../modules/auth/session.service.js";
import { logger } from "../utils/logger.js";

/**
 * Deletes session rows whose `lastActive` is older than the token TTL (#818).
 * Past that age no token of the lineage can still be presented (access JWTs
 * are far shorter-lived and the refresh family has expired), so the row is
 * pure dead weight — listing already treats it as inactive. Revoked rows in
 * the same age band are deleted too: their denylist entries expire on their
 * own schedule in Redis, independent of this table.
 */
export async function cleanupExpiredSessions(): Promise<number> {
  const cutoff = new Date(Date.now() - SESSION_TTL_MS);
  const result = await db
    .delete(sessions)
    .where(lt(sessions.lastActive, cutoff))
    .returning({ id: sessions.id });

  return result.length;
}

let cleanupInterval: ReturnType<typeof setInterval> | null = null;

export function startSessionCleanup(): void {
  const CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

  cleanupInterval = setInterval(async () => {
    try {
      const deleted = await cleanupExpiredSessions();
      if (deleted > 0) {
        logger.info({ deleted }, "Cleaned up expired sessions");
      }
    } catch (err) {
      logger.error({ err }, "Failed to clean up sessions");
    }
  }, CLEANUP_INTERVAL_MS);
}

export function stopSessionCleanup(): void {
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
  }
}
