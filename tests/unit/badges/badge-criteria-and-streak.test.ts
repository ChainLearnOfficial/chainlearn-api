import { describe, it, expect } from "vitest";
import { badgeCriteriaSchema } from "../../../src/modules/badges/badge.types.js";
import { computeConsecutiveStreak } from "../../../src/utils/streak.js";

describe("Badge criteria schema and streak calculation", () => {
  it("does not default count to 1 when omitted", () => {
    const parsed = badgeCriteriaSchema.parse({ days: 7 });
    expect(parsed.days).toBe(7);
    expect(parsed.count).toBeUndefined();
  });

  it("rejects unsupported action criteria at validation time", () => {
    const result = badgeCriteriaSchema.safeParse({ action: "login", count: 1 });
    expect(result.success).toBe(false);
  });

  it("computes consecutive UTC day streaks ending today or yesterday", () => {
    const now = new Date("2026-06-10T15:00:00.000Z");

    expect(
      computeConsecutiveStreak(
        ["2026-06-10", "2026-06-09", "2026-06-08", "2026-06-06"],
        now,
      ),
    ).toBe(3);

    // Single activity yields streak of 1, not 7.
    expect(computeConsecutiveStreak(["2026-06-10"], now)).toBe(1);

    // Gap before yesterday resets streak to 0.
    expect(computeConsecutiveStreak(["2026-06-08", "2026-06-07"], now)).toBe(0);
  });
});
