import { describe, it, expect, vi, beforeEach } from "vitest";

const { insertedValues, mockWebhookRow, mockDb } = vi.hoisted(() => {
  const insertedValues: Array<Record<string, unknown>> = [];
  const mockWebhookRow = {
    id: "11111111-1111-4111-8111-111111111111",
    url: "https://example.com/webhooks",
    events: ["quiz.submitted"],
    secret: "",
    active: true,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
  };

  const mockDb = {
    insert: vi.fn(() => ({
      values: vi.fn((vals: Record<string, unknown>) => {
        insertedValues.push(vals);
        mockWebhookRow.secret = String(vals.secret ?? "");
        return {
          returning: vi.fn().mockResolvedValue([{ ...mockWebhookRow }]),
        };
      }),
    })),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn().mockResolvedValue([{ ...mockWebhookRow }]),
        orderBy: vi.fn(() => ({
          limit: vi.fn(() => ({
            offset: vi.fn().mockResolvedValue([{ ...mockWebhookRow }]),
          })),
        })),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn().mockResolvedValue(undefined),
      })),
    })),
  };

  return { insertedValues, mockWebhookRow, mockDb };
});

vi.mock("../../../src/config/database.js", () => ({
  db: mockDb,
}));

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

import { WebhookService } from "../../../src/modules/admin/webhook.service.js";

describe("WebhookService (#803)", () => {
  let service: WebhookService;

  beforeEach(() => {
    insertedValues.length = 0;
    vi.clearAllMocks();
    service = new WebhookService();
  });

  it("returns the generated 64-char hex HMAC secret once on createWebhook", async () => {
    const result = await service.createWebhook({
      url: "https://example.com/webhooks",
      events: ["quiz.submitted"],
    });

    expect(result.secret).toMatch(/^[a-f0-9]{64}$/);
    expect(insertedValues[0]?.secret).toBe(result.secret);
    expect(result.id).toBe(mockWebhookRow.id);
    expect(result.url).toBe("https://example.com/webhooks");
    expect(result.events).toEqual(["quiz.submitted"]);
  });

  it("omits secret on getWebhook responses", async () => {
    mockWebhookRow.secret = "a".repeat(64);
    const result = await service.getWebhook(mockWebhookRow.id);

    expect(result.id).toBe(mockWebhookRow.id);
    expect("secret" in result).toBe(false);
  });

  it("keeps rotateSecret returning a newly generated 64-char hex secret", async () => {
    mockWebhookRow.secret = "a".repeat(64);
    const rotated = await service.rotateSecret(mockWebhookRow.id);

    expect(rotated.secret).toMatch(/^[a-f0-9]{64}$/);
    expect(rotated.secret).not.toBe("a".repeat(64));
  });
});
