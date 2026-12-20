import { describe, test, expect } from "vitest";
import {
  WEBHOOK_EVENT_TYPES,
  createWebhookSchema,
  updateWebhookSchema,
} from "../../../src/modules/admin/webhook.types.js";

// #808: event subscriptions must be validated against WebhookEventType.
describe("Webhook event validation (#808)", () => {
  const url = "https://example.com/hook";

  test("createWebhookSchema accepts every known event type", () => {
    const result = createWebhookSchema.safeParse({
      url,
      events: [...WEBHOOK_EVENT_TYPES],
    });
    expect(result.success).toBe(true);
  });

  test("createWebhookSchema rejects an unknown/misspelled event", () => {
    const result = createWebhookSchema.safeParse({
      url,
      events: ["quiz.passed", "quiz.passd"],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues[0];
      expect(issue.path).toEqual(["events", 1]);
      expect(issue.message).toContain("Invalid webhook event");
    }
  });

  test("createWebhookSchema still requires at least one event", () => {
    expect(createWebhookSchema.safeParse({ url, events: [] }).success).toBe(false);
  });

  test("updateWebhookSchema rejects an unknown event", () => {
    const result = updateWebhookSchema.safeParse({ events: ["course.renamed"] });
    expect(result.success).toBe(false);
  });

  test("updateWebhookSchema accepts known events and omitted events", () => {
    expect(updateWebhookSchema.safeParse({ events: ["reward.claimed"] }).success).toBe(true);
    expect(updateWebhookSchema.safeParse({ active: false }).success).toBe(true);
  });
});
