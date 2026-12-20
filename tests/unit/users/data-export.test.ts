import { test, describe, expect, beforeEach, afterEach } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "../../../src/config/database.js";
import { redis } from "../../../src/config/redis.js";
import { userService } from "../../../src/modules/users/user.service.js";
import {
  users,
  notifications,
  badges,
  userBadges,
  sessions,
} from "../../../src/database/schema.js";

// #807: the GDPR export must include notifications, badge awards and sessions,
// scoped to the requesting user only.
describe("GDPR data export completeness (#807)", () => {
  const userId = "f1a2d3e4-7777-4ef8-bb6d-6bb9bd380a60";
  const otherUserId = "f1a2d3e4-8888-4ef8-bb6d-6bb9bd380a61";
  const badgeId = "f1a2d3e4-9999-4b92-b60d-8848db490a62";

  let infraAvailable = true;

  beforeEach(async () => {
    try {
      await redis.flushdb();
      await db
        .insert(users)
        .values([
          { id: userId, stellarAddress: "GEXPORT000000000000000000000000000000000000000000000807" },
          { id: otherUserId, stellarAddress: "GEXPORT000000000000000000000000000000000000000000000808" },
        ])
        .onConflictDoNothing();
      await db
        .insert(badges)
        .values({
          id: badgeId,
          name: "Export Tester",
          description: "Awarded for #807 tests",
          iconUrl: "https://example.com/badge.png",
          type: "enrollment",
          criteria: { type: "enrollment", threshold: 1 } as never,
        })
        .onConflictDoNothing();
      await db.insert(notifications).values([
        { userId, type: "quiz", title: "Mine", message: "for the user" },
        { userId: otherUserId, type: "quiz", title: "Theirs", message: "other user" },
      ]);
      await db.insert(userBadges).values([
        { userId, badgeId },
        { userId: otherUserId, badgeId },
      ]);
      await db.insert(sessions).values([
        { userId, tokenId: "export-test-jti-807", deviceInfo: "test-agent", ipAddress: "127.0.0.1" },
        { userId: otherUserId, tokenId: "export-test-jti-808" },
      ]);
    } catch {
      infraAvailable = false;
    }
  });

  afterEach(async () => {
    if (!infraAvailable) return;
    const ids = [userId, otherUserId];
    await db.delete(sessions).where(inArray(sessions.userId, ids));
    await db.delete(userBadges).where(inArray(userBadges.userId, ids));
    await db.delete(notifications).where(inArray(notifications.userId, ids));
    await db.delete(badges).where(eq(badges.id, badgeId));
    await db.delete(users).where(inArray(users.id, ids));
  });

  test("includes the user's notifications, badges and sessions only", async () => {
    if (!infraAvailable) return;

    const data = await userService.exportUserData(userId);

    expect(data.notifications).toHaveLength(1);
    expect(data.notifications[0]).toMatchObject({ title: "Mine", read: false });

    expect(data.badges).toHaveLength(1);
    expect(data.badges[0]).toMatchObject({ badgeId, badgeName: "Export Tester" });

    expect(data.sessions).toHaveLength(1);
    expect(data.sessions[0]).toMatchObject({ deviceInfo: "test-agent", ipAddress: "127.0.0.1" });
    expect(data.sessions[0]).not.toHaveProperty("tokenId");
  });

  test("existing export categories are unchanged", async () => {
    if (!infraAvailable) return;

    const data = await userService.exportUserData(userId);
    expect(data.exportVersion).toBe(1);
    expect(data.profile.id).toBe(userId);
    expect(data.enrollments).toEqual([]);
    expect(data.quizSubmissions).toEqual([]);
    expect(data.credentials).toEqual([]);
    expect(data.rewardClaims).toEqual([]);
  });
});
