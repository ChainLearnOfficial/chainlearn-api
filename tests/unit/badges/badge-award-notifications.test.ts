import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../src/config/database.js", () => {
  const mockDb = {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  };
  return { db: mockDb };
});

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/modules/notifications/notification.service.js", () => ({
  notificationService: { create: vi.fn() },
}));

import { db } from "../../../src/config/database.js";
import { logger } from "../../../src/utils/logger.js";
import { auditLog } from "../../../src/audit/index.js";
import { notificationService } from "../../../src/modules/notifications/notification.service.js";
import { badgeService } from "../../../src/modules/badges/badge.service.js";
import {
  badges,
  users,
  enrollments,
  quizSubmissions,
  credentials,
  userBadges,
} from "../../../src/database/schema.js";

const mockDb = vi.mocked(db);
const userId = "user-123";

const badge = {
  id: "badge-enrollment-1",
  name: "First Step",
  description: "Enrolled in at least 1 course",
  iconUrl: "https://example.com/b1.png",
  type: "enrollment",
  criteria: { count: 1 },
  createdAt: new Date(),
  updatedAt: new Date(),
};

function mockSelectsByTable() {
  mockDb.select.mockImplementation((() => ({
    from: (table: unknown) => {
      if (table === badges) return Promise.resolve([badge]);
      if (table === users) {
        return { where: () => Promise.resolve([{ id: userId }]) };
      }
      if (table === enrollments) {
        return { where: () => Promise.resolve([{ value: 1 }]) };
      }
      if (table === quizSubmissions || table === credentials) {
        return { where: () => Promise.resolve([{ value: 0 }]) };
      }
      if (table === userBadges) {
        return { where: () => Promise.resolve([]) };
      }
      return { where: () => Promise.resolve([]) };
    },
  })) as never);
}

function mockInserts(returnedRows: Array<Array<{ id: string }>>) {
  let call = 0;
  mockDb.insert.mockImplementation((() => ({
    values: () => ({
      onConflictDoNothing: () => ({
        returning: async () => {
          const rows = returnedRows[call] ?? [];
          call++;
          return rows;
        },
      }),
    }),
  })) as never);
}

describe("BadgeService — award notification correctness (#796)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(notificationService.create).mockResolvedValue(undefined);
    vi.mocked(auditLog).mockResolvedValue(undefined);
  });

  it("produces exactly one notification when two evaluations race for the same badge", async () => {
    mockSelectsByTable();
    mockInserts([[{ id: "user-badge-1" }], []]);

    await Promise.all([
      badgeService.evaluateUserBadges(userId),
      badgeService.evaluateUserBadges(userId),
    ]);

    expect(mockDb.insert).toHaveBeenCalledTimes(2);
    expect(notificationService.create).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledTimes(1);
  });

  it("does not notify when the insert is a no-op because the badge is already awarded", async () => {
    mockSelectsByTable();
    mockInserts([[]]);

    await badgeService.evaluateUserBadges(userId);

    expect(notificationService.create).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it("logs a notification-specific error and keeps the award when notification creation fails", async () => {
    mockSelectsByTable();
    mockInserts([[{ id: "user-badge-1" }]]);
    vi.mocked(notificationService.create).mockRejectedValueOnce(
      new Error("notification store unavailable"),
    );

    await expect(badgeService.evaluateUserBadges(userId)).resolves.toBeUndefined();

    expect(notificationService.create).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith("badge.awarded", {
      userId,
      badgeId: badge.id,
      badgeName: badge.name,
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId, badgeId: badge.id }),
      "Failed to dispatch badge notification",
    );
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.anything(),
      "Failed to award badge",
    );
  });
});
