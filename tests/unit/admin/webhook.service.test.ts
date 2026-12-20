import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockDb } = vi.hoisted(() => ({
  mockDb: {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("../../../src/config/database.js", () => ({ db: mockDb }));
vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { webhookService } from "../../../src/modules/admin/webhook.service.js";
import { NotFoundError } from "../../../src/utils/errors.js";

function makeSelectChain(rows: unknown[]) {
  const chain: any = {};
  chain.then = (resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(rows).then(resolve, reject);
  chain.from = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockReturnValue(chain);
  chain.orderBy = vi.fn().mockReturnValue(chain);
  chain.limit = vi.fn().mockReturnValue(chain);
  chain.offset = vi.fn().mockReturnValue(chain);
  return chain;
}

const ADMIN_ID = "00000000-0000-4000-8000-0000000000ad";

describe("Admin WebhookService CRUD unit tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("createWebhook generates a 256-bit hex secret and returns it once at creation", async () => {
    let insertedSecret = "";
    mockDb.insert.mockReturnValueOnce({
      values: vi.fn((val: { url: string; events: string[]; secret: string }) => {
        insertedSecret = val.secret;
        return {
          returning: vi.fn().mockResolvedValue([
            {
              id: "wh-1",
              url: val.url,
              events: val.events,
              secret: val.secret,
              active: true,
              createdAt: new Date("2026-01-01T00:00:00.000Z"),
              updatedAt: new Date("2026-01-01T00:00:00.000Z"),
            },
          ]),
        };
      }),
    });

    const created = await webhookService.createWebhook(
      { url: "https://example.com/hook", events: ["enrollment.created"] },
      ADMIN_ID,
    );

    expect(created.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(created.secret).toBe(insertedSecret);
    expect(created.url).toBe("https://example.com/hook");
  });

  it("getWebhook and listWebhooks never expose the webhook secret", async () => {
    const dbRow = {
      id: "wh-1",
      url: "https://example.com/hook",
      events: ["enrollment.created"],
      secret: "super-secret-value-must-never-leak",
      active: true,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    };

    mockDb.select.mockReturnValueOnce(makeSelectChain([dbRow]));
    const single = await webhookService.getWebhook("wh-1");
    expect("secret" in single).toBe(false);
    expect(JSON.stringify(single)).not.toContain("super-secret-value-must-never-leak");

    mockDb.select
      .mockReturnValueOnce(makeSelectChain([{ count: 1 }]))
      .mockReturnValueOnce(makeSelectChain([dbRow]));
    const listed = await webhookService.listWebhooks(1, 20);
    expect(listed.total).toBe(1);
    expect("secret" in listed.webhooks[0]!).toBe(false);
  });

  it("updateWebhook updates fields and omits secret from response", async () => {
    const existing = {
      id: "wh-1",
      url: "https://example.com/hook",
      events: ["enrollment.created"],
      secret: "secret",
      active: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const updated = { ...existing, active: false, events: ["credential.minted"] };

    mockDb.select.mockReturnValueOnce(makeSelectChain([existing]));
    mockDb.update.mockReturnValueOnce({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue([updated]),
        }),
      }),
    });

    const res = await webhookService.updateWebhook(
      "wh-1",
      { active: false, events: ["credential.minted"] },
      ADMIN_ID,
    );

    expect(res.active).toBe(false);
    expect(res.events).toEqual(["credential.minted"]);
    expect("secret" in res).toBe(false);
  });

  it("deleteWebhook deletes an existing webhook and throws NotFoundError if missing", async () => {
    mockDb.select.mockReturnValueOnce(
      makeSelectChain([{ id: "wh-1", url: "https://example.com/hook" }]),
    );
    mockDb.delete.mockReturnValueOnce({
      where: vi.fn().mockResolvedValue(undefined),
    });

    await expect(webhookService.deleteWebhook("wh-1", ADMIN_ID)).resolves.toBeUndefined();

    mockDb.select.mockReturnValueOnce(makeSelectChain([]));
    await expect(webhookService.deleteWebhook("missing", ADMIN_ID)).rejects.toThrow(
      NotFoundError,
    );
  });

  it("getWebhookAttempts returns attempts matching the webhook", async () => {
    mockDb.select
      .mockReturnValueOnce(makeSelectChain([{ id: "wh-1" }]))
      .mockReturnValueOnce(makeSelectChain([{ count: 1 }]))
      .mockReturnValueOnce(
        makeSelectChain([
          {
            id: "att-1",
            webhookId: "wh-1",
            event: "enrollment.created",
            payload: {},
            status: "delivered",
            attempts: 1,
            lastStatusCode: 200,
            lastError: null,
            nextRetryAt: null,
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            updatedAt: new Date("2026-01-01T00:00:00.000Z"),
          },
        ]),
      );

    const res = await webhookService.getWebhookAttempts("wh-1", 1, 20);
    expect(res.total).toBe(1);
    expect(res.attempts).toHaveLength(1);
    expect(res.attempts[0]?.event).toBe("enrollment.created");
  });
});
