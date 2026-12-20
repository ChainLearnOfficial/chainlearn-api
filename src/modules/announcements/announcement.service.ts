import { and, count, desc, eq, gt, or, isNull } from "drizzle-orm";
import { db } from "../../config/database.js";
import { announcements } from "../../database/schema.js";
import { NotFoundError } from "../../utils/errors.js";
import { auditLog } from "../../audit/index.js";
import { logger } from "../../utils/logger.js";
import { notificationService } from "../notifications/notification.service.js";
import type {
  Announcement,
  AnnouncementsAdminPage,
  CreateAnnouncementBody,
  UpdateAnnouncementBody,
  ListAnnouncementsAdminQuery,
} from "./announcement.types.js";

/**
 * Priorities that are pushed into every active user's notification inbox on
 * creation (#812). `normal` announcements are feed-only: they appear in the
 * public GET /announcements feed but never generate notifications, so routine
 * notices can't spam users.
 */
export const FAN_OUT_PRIORITIES: ReadonlySet<string> = new Set([
  "high",
  "urgent",
]);

export const ANNOUNCEMENT_NOTIFICATION_TYPE = "announcement";

/** Notification messages are capped at 5000 chars; announcements are not. */
const NOTIFICATION_MESSAGE_MAX = 5000;

export class AnnouncementService {
  private toAnnouncement(row: typeof announcements.$inferSelect): Announcement {
    return {
      id: row.id,
      title: row.title,
      message: row.message,
      priority: row.priority as Announcement["priority"],
      active: row.active,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
    };
  }

  /**
   * Active, unexpired announcements for the public feed (#353) —
   * `active = true` and either no expiry or one still in the future.
   */
  async listActive(): Promise<Announcement[]> {
    const rows = await db
      .select()
      .from(announcements)
      .where(
        and(
          eq(announcements.active, true),
          or(isNull(announcements.expiresAt), gt(announcements.expiresAt, new Date())),
        ),
      )
      .orderBy(desc(announcements.createdAt));

    return rows.map((row) => this.toAnnouncement(row));
  }

  /** Every announcement (active, inactive, and expired), paginated — for
   *  the admin console, which needs to see and manage the full set. */
  async listAll(query: ListAnnouncementsAdminQuery): Promise<AnnouncementsAdminPage> {
    const offset = (query.page - 1) * query.limit;

    const [[totalResult], rows] = await Promise.all([
      db.select({ value: count() }).from(announcements),
      db
        .select()
        .from(announcements)
        .orderBy(desc(announcements.createdAt))
        .limit(query.limit)
        .offset(offset),
    ]);

    return {
      announcements: rows.map((row) => this.toAnnouncement(row)),
      total: totalResult?.value ?? 0,
    };
  }

  async create(data: CreateAnnouncementBody, actorId: string): Promise<Announcement> {
    const [row] = await db
      .insert(announcements)
      .values({
        title: data.title,
        message: data.message,
        priority: data.priority,
        active: data.active,
        expiresAt: data.expiresAt,
      })
      .returning();

    await auditLog("announcement.created", {
      actorId,
      announcementId: row.id,
      priority: row.priority,
    });
    logger.info({ announcementId: row.id }, "Announcement created");

    await this.fanOut(row);

    return this.toAnnouncement(row);
  }

  /**
   * Notification fan-out policy (#812):
   *
   * - Fires once, on creation, and only for `high`/`urgent` announcements
   *   that are active and not already expired.
   * - Every active user (not soft-deleted, not banned) is notified, via a
   *   single batched `INSERT ... SELECT` — never one insert per user.
   * - Edits never (re-)notify, including priority escalation or
   *   re-activation via update(). An admin who needs to re-alert users
   *   should create a new announcement.
   * - Best-effort: a fan-out failure is logged and does not fail the
   *   announcement create, which has already committed.
   */
  private async fanOut(row: typeof announcements.$inferSelect): Promise<void> {
    if (!FAN_OUT_PRIORITIES.has(row.priority) || !row.active) return;
    if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return;

    try {
      const notified = await notificationService.createForActiveUsers({
        type: ANNOUNCEMENT_NOTIFICATION_TYPE,
        title: row.title,
        message:
          row.message.length > NOTIFICATION_MESSAGE_MAX
            ? `${row.message.slice(0, NOTIFICATION_MESSAGE_MAX - 1)}…`
            : row.message,
      });
      logger.info(
        { announcementId: row.id, priority: row.priority, notified },
        "Announcement fanned out to notifications",
      );
    } catch (err) {
      logger.error(
        { err, announcementId: row.id },
        "Announcement notification fan-out failed",
      );
    }
  }

  /** Updates never trigger notification fan-out — see fanOut(). */
  async update(id: string, data: UpdateAnnouncementBody): Promise<Announcement> {
  async update(
    id: string,
    data: UpdateAnnouncementBody,
    actorId: string,
  ): Promise<Announcement> {
    const [row] = await db
      .update(announcements)
      .set(data)
      .where(eq(announcements.id, id))
      .returning();

    if (!row) {
      throw new NotFoundError("Announcement");
    }

    await auditLog("announcement.updated", { actorId, announcementId: id });
    logger.info({ announcementId: id }, "Announcement updated");

    return this.toAnnouncement(row);
  }

  async remove(id: string, actorId: string): Promise<void> {
    const [row] = await db
      .delete(announcements)
      .where(eq(announcements.id, id))
      .returning();

    if (!row) {
      throw new NotFoundError("Announcement");
    }

    await auditLog("announcement.deleted", { actorId, announcementId: id });
    logger.info({ announcementId: id }, "Announcement deleted");
  }
}

export const announcementService = new AnnouncementService();
