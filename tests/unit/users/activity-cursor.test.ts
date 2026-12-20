/**
 * #805: activity feed keyset pagination must not skip items that share the
 * page-boundary timestamp.
 */
import { describe, it, expect } from "vitest";
import {
  compareActivityKeys,
  decodeActivityCursor,
  encodeActivityCursor,
  isAfterActivityCursor,
  tieBehaviour,
  type ActivityCursor,
} from "../../../src/modules/users/activity-cursor.js";
import { activityQuerySchema } from "../../../src/modules/users/user.types.js";
import type { UserActivityType } from "../../../src/modules/users/user.types.js";

type Item = { timestamp: Date; type: UserActivityType; id: string };

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/**
 * Stand-in for the four SQL source queries: each source filters with the
 * same per-type rule getActivity builds from tieBehaviour(), orders by
 * (timestamp DESC, id DESC) and returns limit + 1 rows. The merge then works
 * exactly as getActivity does.
 */
function fetchPage(all: Item[], cursor: ActivityCursor | null, limit: number) {
  const types: UserActivityType[] = ["enrollment", "quiz_submission", "credential_mint", "reward_claim"];
  const fetched: Item[] = [];
  for (const type of types) {
    const rows = all
      .filter((item) => item.type === type)
      .filter((item) => {
        if (!cursor) return true;
        const t = item.timestamp.getTime();
        const c = cursor.timestamp.getTime();
        switch (tieBehaviour(type, cursor)) {
          case "include":
            return t <= c;
          case "exclude":
            return t < c;
          case "byId":
            return t < c || (t === c && item.id < cursor.id);
        }
      })
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime() || (a.id < b.id ? 1 : -1))
      .slice(0, limit + 1);
    fetched.push(...rows);
  }
  const merged = fetched
    .filter((item) => !cursor || isAfterActivityCursor(item, cursor))
    .sort(compareActivityKeys);
  const page = merged.slice(0, limit);
  const last = page[page.length - 1];
  return {
    page,
    nextCursor: merged.length > limit && last ? encodeActivityCursor(last) : null,
  };
}

function pageThrough(all: Item[], limit: number): Item[] {
  const seen: Item[] = [];
  let cursor: ActivityCursor | null = null;
  for (let guard = 0; guard < 1000; guard++) {
    const { page, nextCursor } = fetchPage(all, cursor, limit);
    seen.push(...page);
    if (!nextCursor) return seen;
    cursor = decodeActivityCursor(nextCursor);
    expect(cursor).not.toBeNull();
  }
  throw new Error("pagination did not terminate");
}

const key = (i: Item) => `${i.type}:${i.id}`;

describe("activity feed keyset pagination (#805)", () => {
  it("does not skip items when a page boundary falls inside a same-timestamp group", () => {
    const shared = new Date("2026-01-01T12:00:00.000Z");
    const items: Item[] = [
      { timestamp: new Date("2026-01-02T00:00:00.000Z"), type: "enrollment", id: uuid(1) },
      // A burst of submissions and their reward claims at one instant: the
      // same submission id appears under both types.
      ...[2, 3, 4].flatMap((n) => [
        { timestamp: shared, type: "quiz_submission" as const, id: uuid(n) },
        { timestamp: shared, type: "reward_claim" as const, id: uuid(n) },
      ]),
      { timestamp: shared, type: "enrollment", id: uuid(5) },
      { timestamp: new Date("2025-12-31T00:00:00.000Z"), type: "credential_mint", id: uuid(6) },
    ];

    // limit 2 forces boundaries in the middle of the 7-item shared group.
    const seen = pageThrough(items, 2);

    expect(seen.map(key).sort()).toEqual(items.map(key).sort());
    expect(new Set(seen.map(key)).size).toBe(seen.length);
  });

  it("returns every item exactly once in order for any page size", () => {
    const items: Item[] = [];
    const types: UserActivityType[] = ["enrollment", "quiz_submission", "credential_mint", "reward_claim"];
    for (let n = 0; n < 60; n++) {
      // Only 5 distinct timestamps across 60 items: heavy collisions.
      items.push({
        timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, n % 5)),
        type: types[n % 4],
        id: uuid(1000 + ((n * 37) % 60)),
      });
    }
    const expected = [...items].sort(compareActivityKeys).map(key);

    for (const limit of [1, 2, 3, 7, 20, 50]) {
      expect(pageThrough(items, limit).map(key)).toEqual(expected);
    }
  });

  it("does not repeat items when newer ones are inserted between page fetches", () => {
    const shared = new Date("2026-01-01T12:00:00.000Z");
    const items: Item[] = [1, 2, 3, 4].map((n) => ({
      timestamp: shared,
      type: "quiz_submission" as const,
      id: uuid(n),
    }));

    const first = fetchPage(items, null, 2);
    items.push({ timestamp: new Date("2026-02-01T00:00:00.000Z"), type: "enrollment", id: uuid(99) });
    const second = fetchPage(items, decodeActivityCursor(first.nextCursor!), 2);

    const all = [...first.page, ...second.page].map(key);
    expect(new Set(all).size).toBe(4);
    expect(all).not.toContain(`enrollment:${uuid(99)}`);
  });
});

describe("activity cursor encoding (#805)", () => {
  it("round-trips an opaque cursor", () => {
    const item: Item = { timestamp: new Date("2026-03-04T05:06:07.089Z"), type: "reward_claim", id: uuid(7) };
    const decoded = decodeActivityCursor(encodeActivityCursor(item));
    expect(decoded).toEqual(item);
  });

  it("accepts a legacy ISO timestamp cursor with its old strictly-older meaning", () => {
    const cursor = decodeActivityCursor("2026-01-01T12:00:00.000Z")!;
    expect(cursor.type).toBe("");
    const sameInstant: Item = { timestamp: cursor.timestamp, type: "enrollment", id: uuid(1) };
    const older: Item = { timestamp: new Date(cursor.timestamp.getTime() - 1), type: "enrollment", id: uuid(1) };
    expect(isAfterActivityCursor(sameInstant, cursor)).toBe(false);
    expect(isAfterActivityCursor(older, cursor)).toBe(true);
  });

  it("rejects malformed cursors", () => {
    expect(decodeActivityCursor("not-a-cursor")).toBeNull();
    const badType = Buffer.from(JSON.stringify({ t: "2026-01-01T00:00:00.000Z", k: "nope", i: uuid(1) })).toString("base64url");
    expect(decodeActivityCursor(badType)).toBeNull();
    const badId = Buffer.from(JSON.stringify({ t: "2026-01-01T00:00:00.000Z", k: "enrollment", i: "x' OR 1=1" })).toString("base64url");
    expect(decodeActivityCursor(badId)).toBeNull();

    expect(activityQuerySchema.safeParse({ cursor: "garbage" }).success).toBe(false);
    expect(
      activityQuerySchema.safeParse({
        cursor: encodeActivityCursor({ timestamp: new Date(), type: "enrollment", id: uuid(1) }),
      }).success,
    ).toBe(true);
  });
});
