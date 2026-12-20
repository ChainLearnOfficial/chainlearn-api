/**
 * Keyset cursor for the merged user activity feed (#805).
 *
 * The feed merges four sources newest-first. It used to page on the last
 * item's timestamp alone and resume with `timestamp < cursor`, which skipped
 * every item that shared the boundary timestamp but didn't fit on the page.
 * That is routine here: a quiz_submission and its reward_claim are both
 * stamped with the same quizSubmissions.submittedAt.
 *
 * Items are now totally ordered by (timestamp DESC, type DESC, id DESC) and
 * the cursor records all three for the last item on the page, so the next
 * page resumes strictly after that exact item. `type` is part of the key
 * because the same submission id appears as both a quiz_submission and a
 * reward_claim. Timestamps are compared at millisecond precision, which is
 * what a JS Date (and therefore the cursor) can carry; the SQL side
 * truncates to match.
 *
 * Items inserted after a client starts paging with a timestamp newer than
 * the cursor are not shown on later pages (they belong before it); fetch
 * from the start again to see them. No item is shown twice or skipped.
 *
 * The cursor is opaque base64url. A bare ISO-8601 timestamp — the old cursor
 * format — is still accepted and keeps its old meaning (strictly older
 * than the timestamp) so cursors held by existing clients keep working.
 */

import type { UserActivityType } from "./user.types.js";

export interface ActivityCursor {
  /** Millisecond-precision timestamp of the last item on the previous page. */
  timestamp: Date;
  /** Its activity type, or "" for a legacy timestamp-only cursor. */
  type: UserActivityType | "";
  /** Its source row id (lowercase UUID), or "" for a legacy cursor. */
  id: string;
}

const ACTIVITY_TYPES: readonly UserActivityType[] = [
  "enrollment",
  "quiz_submission",
  "credential_mint",
  "reward_claim",
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export function encodeActivityCursor(item: {
  timestamp: Date;
  type: UserActivityType;
  id: string;
}): string {
  return Buffer.from(
    JSON.stringify({ t: item.timestamp.toISOString(), k: item.type, i: item.id.toLowerCase() }),
    "utf8",
  ).toString("base64url");
}

/** Returns null for anything that isn't a cursor this module produced (or a legacy ISO timestamp). */
export function decodeActivityCursor(raw: string): ActivityCursor | null {
  if (ISO_RE.test(raw)) {
    const timestamp = new Date(raw);
    return Number.isNaN(timestamp.getTime()) ? null : { timestamp, type: "", id: "" };
  }
  try {
    const decoded: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (typeof decoded !== "object" || decoded === null) return null;
    const { t, k, i } = decoded as Record<string, unknown>;
    if (typeof t !== "string" || typeof k !== "string" || typeof i !== "string") return null;
    if (!(ACTIVITY_TYPES as readonly string[]).includes(k) || !UUID_RE.test(i)) return null;
    const timestamp = new Date(t);
    if (Number.isNaN(timestamp.getTime())) return null;
    return { timestamp, type: k as UserActivityType, id: i.toLowerCase() };
  } catch {
    return null;
  }
}

/**
 * Total order used by the feed: negative when `a` comes before `b`
 * (i.e. `a` is newer / sorts first).
 */
export function compareActivityKeys(
  a: { timestamp: Date; type: string; id: string },
  b: { timestamp: Date; type: string; id: string },
): number {
  const dt = b.timestamp.getTime() - a.timestamp.getTime();
  if (dt !== 0) return dt;
  if (a.type !== b.type) return a.type < b.type ? 1 : -1;
  if (a.id !== b.id) return a.id < b.id ? 1 : -1;
  return 0;
}

/** True when `item` sorts strictly after the cursor, i.e. belongs on a later page. */
export function isAfterActivityCursor(
  item: { timestamp: Date; type: string; id: string },
  cursor: ActivityCursor,
): boolean {
  return compareActivityKeys(item, cursor) > 0;
}

/**
 * How a source whose rows all have activity type `type` relates to the
 * cursor at the cursor's exact timestamp. Drives the per-source SQL filter:
 * - "include": every row at that timestamp sorts after the cursor (`<=`)
 * - "exclude": none does (`<`)
 * - "byId":    the cursor is in this source; break the tie on id
 */
export function tieBehaviour(
  type: UserActivityType,
  cursor: ActivityCursor,
): "include" | "exclude" | "byId" {
  if (type === cursor.type) return "byId";
  return type < cursor.type ? "include" : "exclude";
}
