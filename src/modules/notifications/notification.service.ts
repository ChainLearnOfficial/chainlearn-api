import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../config/database.js";
import { notifications, users } from "../../database/schema.js";
import { NotFoundError } from "../../utils/errors.js";
import type {
  ListNotificationsQuery,
  NotificationItem,
  NotificationsPage,
} from "./notification.types.js";

const createNotificationSchema = z.object({
  userId: z.string().min(1),
  type: z.string().min(1),
  title: z.string().min(1).max(255),
  message: z.string().min(1).max(5000),
});

export class NotificationService {
  private toItem(row: typeof notifications.$inferSelect): NotificationItem {
    return {
      id: row.id,
      type: row.type,
      title: row.title,
      message: row.message,
      read: row.read,
      createdAt: row.createdAt,
    };
  }

  /**
   * Paginated notifications for a user, newest first, with the total
   * unread count (independent of the current page) so a client can show a
   * badge without paging through every notification.
   */
  async list(
    userId: string,
    query: ListNotificationsQuery,
  ): Promise<NotificationsPage> {
    const offset = (query.page - 1) * query.limit;

    const [[totalResult], [unreadResult], rows] = await Promise.all([
      db
        .select({ value: count() })
        .from(notifications)
        .where(eq(notifications.userId, userId)),
      db
        .select({ value: count() })
        .from(notifications)
        .where(
          and(eq(notifications.userId, userId), eq(notifications.read, false)),
        ),
      db
        .select()
        .from(notifications)
        .where(eq(notifications.userId, userId))
        .orderBy(desc(notifications.createdAt))
        .limit(query.limit)
        .offset(offset),
    ]);

    return {
      notifications: rows.map((row) => this.toItem(row)),
      total: totalResult?.value ?? 0,
      unreadCount: unreadResult?.value ?? 0,
    };
  }

  /** Marks a single notification as read. Scoped to the owning user. */
  async markRead(
    userId: string,
    notificationId: string,
  ): Promise<NotificationItem> {
    const [updated] = await db
      .update(notifications)
      .set({ read: true })
      .where(
        and(
          eq(notifications.id, notificationId),
          eq(notifications.userId, userId),
        ),
      )
      .returning();

    if (!updated) {
      throw new NotFoundError("Notification");
    }

    return this.toItem(updated);
  }

  async markAllRead(userId: string): Promise<{ count: number }> {
    const result = await db
      .update(notifications)
      .set({ read: true })
      .where(and(eq(notifications.userId, userId), eq(notifications.read, false)))
      .returning({ id: notifications.id });

    return { count: result.length };
  }

  /** Create a notification for a user (e.g. when an achievement or badge is unlocked). */
  async create(data: {
    userId: string;
    type: string;
    title: string;
    message: string;
  }): Promise<NotificationItem> {
    const validated = createNotificationSchema.parse(data);
    const [created] = await db
      .insert(notifications)
      .values({
        userId: validated.userId,
        type: validated.type,
        title: validated.title,
        message: validated.message,
        read: false,
      })
      .returning();

    return this.toItem(created);
  }

  /**
   * Fan a notification out to every active user — not soft-deleted, not
   * banned — in a single `INSERT ... SELECT` (#812). The recipient list is
   * never loaded into the application and there is no per-user round trip,
   * so the cost is one statement regardless of user count.
   *
   * @returns The number of notifications created.
   */
  async createForActiveUsers(data: {
    type: string;
    title: string;
    message: string;
  }): Promise<number> {
    const validated = createNotificationSchema
      .omit({ userId: true })
      .parse(data);

    const result = await db.insert(notifications).select((qb) =>
      qb
        .select({
          id: sql<string>`gen_random_uuid()`.as("id"),
          userId: sql<string>`${users.id}`.as("user_id"),
          type: sql<string>`${validated.type}::varchar`.as("type"),
          title: sql<string>`${validated.title}::varchar`.as("title"),
          message: sql<string>`${validated.message}::text`.as("message"),
          read: sql<boolean>`false`.as("read"),
          createdAt: sql<Date>`now()`.as("created_at"),
        })
        .from(users)
        .where(and(isNull(users.deletedAt), isNull(users.bannedAt))),
    );

    return result.rowCount ?? 0;
  }
}

export const notificationService = new NotificationService();
