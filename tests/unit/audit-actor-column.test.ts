/**
 * #806: auditLog writes the actor into the indexed audit_logs.actor_id
 * column, while still keeping it in the JSONB fields payload.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const values = vi.fn().mockResolvedValue(undefined);

vi.mock("../../src/config/database.js", () => ({
  db: { insert: vi.fn(() => ({ values })) },
}));

vi.mock("../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

import { auditLog } from "../../src/audit/index.js";

const ADMIN_ID = "00000000-0000-4000-8000-0000000000ad";

describe("auditLog actor column (#806)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("writes actorId to the actor_id column and keeps it in fields", async () => {
    await auditLog("credits.granted", { userId: "u1", amount: 5, actorId: ADMIN_ID });

    const row = values.mock.calls[0][0];
    expect(row.actorId).toBe(ADMIN_ID);
    expect(row.fields).toMatchObject({ actorId: ADMIN_ID, userId: "u1", amount: 5 });
  });

  it("leaves actor_id null for events without an actor", async () => {
    await auditLog("quiz.submitted", { userId: "u1" });

    expect(values.mock.calls[0][0].actorId).toBeNull();
  });
});
