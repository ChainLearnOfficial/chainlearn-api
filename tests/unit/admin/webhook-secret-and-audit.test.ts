/**
 * #803: the create response carries the generated HMAC secret, read paths
 * never do, and rotateSecret still returns the new one.
 * #806: webhook/ban audit entries carry the acting admin, and webhook
 * updates record before/after values.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../src/config/database.js", () => ({
  db: {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/cache/index.js", () => ({
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheKeyPattern: (...p: (string | number)[]) => `${p.join(":")}:*`,
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
  cacheKey: (...p: (string | number)[]) => p.join(":"),
}));

import { db } from "../../../src/config/database.js";
import { auditLog } from "../../../src/audit/index.js";
import { webhookService } from "../../../src/modules/admin/webhook.service.js";
import { adminUsersService } from "../../../src/modules/admin/admin-users.service.js";

const mockDb = vi.mocked(db, true);
const ADMIN_ID = "00000000-0000-4000-8000-0000000000ad";

const row = (overrides: Record<string, unknown> = {}) => ({
  id: "wh-1",
  url: "https://hooks.example.com/a",
  events: ["quiz.passed"],
  secret: "stored-secret",
  active: true,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

function insertReturning(rows: unknown[]) {
  const values = vi.fn().mockReturnValue({ returning: vi.fn().mockResolvedValue(rows) });
  return { values };
}

function selectWhere(rows: unknown[]) {
  return { from: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(rows) }) };
}

function updateReturning(rows: unknown[]) {
  return {
    set: vi.fn().mockReturnValue({
      where: vi.fn().mockReturnValue(
        Object.assign(Promise.resolve(undefined), {
          returning: vi.fn().mockResolvedValue(rows),
        }),
      ),
    }),
  };
}

describe("webhook secret exposure (#803)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the secret that was stored, in the create response", async () => {
    const insert = insertReturning([]);
    insert.values.mockImplementation((values: { secret: string }) => ({
      returning: vi.fn().mockResolvedValue([row({ secret: values.secret })]),
    }));
    mockDb.insert.mockReturnValue(insert as any);

    const created = await webhookService.createWebhook(
      { url: "https://hooks.example.com/a", events: ["quiz.passed"] },
      ADMIN_ID,
    );

    const stored = insert.values.mock.calls[0][0].secret;
    expect(created.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(created.secret).toBe(stored);
  });

  it("does not put the secret in the audit log", async () => {
    mockDb.insert.mockReturnValue(insertReturning([row()]) as any);
    await webhookService.createWebhook({ url: "https://hooks.example.com/a", events: ["quiz.passed"] }, ADMIN_ID);

    const fields = vi.mocked(auditLog).mock.calls[0][1];
    expect(JSON.stringify(fields)).not.toContain("stored-secret");
    expect(fields).toMatchObject({ actorId: ADMIN_ID, webhookId: "wh-1" });
  });

  it("never includes the secret on get", async () => {
    mockDb.select.mockReturnValue(selectWhere([row()]) as any);
    const fetched = await webhookService.getWebhook("wh-1");
    expect(fetched).not.toHaveProperty("secret");
  });

  it("never includes the secret on list", async () => {
    mockDb.select
      .mockReturnValueOnce({ from: vi.fn().mockResolvedValue([{ count: 1 }]) } as any)
      .mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          orderBy: vi.fn().mockReturnValue({
            limit: vi.fn().mockReturnValue({ offset: vi.fn().mockResolvedValue([row()]) }),
          }),
        }),
      } as any);

    const { webhooks } = await webhookService.listWebhooks(1, 20);
    expect(webhooks).toHaveLength(1);
    expect(webhooks[0]).not.toHaveProperty("secret");
  });

  it("rotateSecret still returns a fresh secret", async () => {
    mockDb.select.mockReturnValue(selectWhere([row()]) as any);
    mockDb.update.mockReturnValue(updateReturning([]) as any);

    const { secret } = await webhookService.rotateSecret("wh-1", ADMIN_ID);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(secret).not.toBe("stored-secret");
    expect(auditLog).toHaveBeenCalledWith("webhook.secret_rotated", { actorId: ADMIN_ID, webhookId: "wh-1" });
  });
});

describe("admin mutation audit attribution (#806)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("webhook update records actor and before/after values for url and events", async () => {
    const before = row();
    const after = row({ url: "https://hooks.example.com/b", events: ["quiz.passed", "reward.claimed"] });
    mockDb.select.mockReturnValue(selectWhere([before]) as any);
    mockDb.update.mockReturnValue(updateReturning([after]) as any);

    await webhookService.updateWebhook(
      "wh-1",
      { url: "https://hooks.example.com/b", events: ["quiz.passed", "reward.claimed"] },
      ADMIN_ID,
    );

    expect(auditLog).toHaveBeenCalledWith("webhook.updated", {
      actorId: ADMIN_ID,
      webhookId: "wh-1",
      changes: ["url", "events"],
      before: { url: "https://hooks.example.com/a", events: ["quiz.passed"] },
      after: { url: "https://hooks.example.com/b", events: ["quiz.passed", "reward.claimed"] },
    });
  });

  it("webhook delete records the actor", async () => {
    mockDb.select.mockReturnValue(selectWhere([row()]) as any);
    mockDb.delete.mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) } as any);

    await webhookService.deleteWebhook("wh-1", ADMIN_ID);

    expect(auditLog).toHaveBeenCalledWith(
      "webhook.deleted",
      expect.objectContaining({ actorId: ADMIN_ID, webhookId: "wh-1" }),
    );
  });

  it("banning a user writes an attributed audit entry", async () => {
    mockDb.update.mockReturnValue(updateReturning([{ id: "user-1" }]) as any);

    await adminUsersService.banUser("user-1", "spam", ADMIN_ID);

    expect(auditLog).toHaveBeenCalledWith("user.banned", {
      userId: "user-1",
      reason: "spam",
      actorId: ADMIN_ID,
    });
  });
});
