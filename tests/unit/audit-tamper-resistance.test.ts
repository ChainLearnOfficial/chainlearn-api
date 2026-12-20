import { describe, it, expect, vi, beforeEach } from "vitest";

const insertedRows: Array<Record<string, unknown>> = [];

vi.mock("../../src/config/database.js", () => ({
  db: {
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<void>) => {
      const tx = {
        execute: vi.fn().mockResolvedValue(undefined),
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              orderBy: vi.fn(() => ({
                limit: vi.fn(async () => {
                  const last = insertedRows[insertedRows.length - 1];
                  return last ? [{ rowHash: last.rowHash }] : [];
                }),
              })),
            })),
          })),
        })),
        insert: vi.fn(() => ({
          values: vi.fn(async (val: Record<string, unknown>) => {
            insertedRows.push({
              id: `row-${insertedRows.length + 1}`,
              sequenceNumber: insertedRows.length + 1,
              ...val,
            });
          }),
        })),
      };
      await fn(tx);
    }),
  },
}));

vi.mock("../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

import {
  auditLog,
  computeAuditRowHash,
  GENESIS_AUDIT_HASH,
  verifyAuditLogChain,
  type AuditableRow,
} from "../../src/audit/index.js";

describe("audit log tamper resistance", () => {
  beforeEach(() => {
    insertedRows.length = 0;
    vi.clearAllMocks();
  });

  it("chains hashes across sequential audit inserts and verifies cleanly", async () => {
    await auditLog("auth.login", { userId: "u1" });
    await auditLog("course.enrolled", { userId: "u1", courseId: "c1" });
    await auditLog("credits.granted", { userId: "u1", amount: 10, actorId: "admin-1" });

    expect(insertedRows).toHaveLength(3);
    expect(insertedRows[0].prevHash).toBe(GENESIS_AUDIT_HASH);
    expect(insertedRows[1].prevHash).toBe(insertedRows[0].rowHash);
    expect(insertedRows[2].prevHash).toBe(insertedRows[1].rowHash);

    const result = verifyAuditLogChain(insertedRows as unknown as AuditableRow[]);
    expect(result).toEqual({ valid: true, checkedCount: 3 });
  });

  it("produces identical hashes regardless of JSONB object key order", () => {
    const hashA = computeAuditRowHash({
      prevHash: GENESIS_AUDIT_HASH,
      event: "credits.granted",
      fields: { userId: "u1", amount: 5, nested: { b: 2, a: 1 } },
      actorId: "admin-1",
    });
    const hashB = computeAuditRowHash({
      prevHash: GENESIS_AUDIT_HASH,
      event: "credits.granted",
      fields: { nested: { a: 1, b: 2 }, amount: 5, userId: "u1" },
      actorId: "admin-1",
    });

    expect(hashA).toBe(hashB);
  });

  it("detects modified row payloads", async () => {
    await auditLog("auth.login", { userId: "u1" });
    await auditLog("credits.granted", { userId: "u1", amount: 10, actorId: "admin-1" });

    const tampered = insertedRows.map((r) => ({ ...r })) as unknown as AuditableRow[];
    (tampered[1].fields as Record<string, unknown>).amount = 9999;

    const result = verifyAuditLogChain(tampered);
    expect(result.valid).toBe(false);
    expect(result.brokenAtId).toBe("row-2");
    expect(result.reason).toBe("Row hash mismatch");
  });

  it("detects deleted rows via sequence gaps", async () => {
    await auditLog("auth.login", { userId: "u1" });
    await auditLog("course.enrolled", { userId: "u1", courseId: "c1" });
    await auditLog("credits.granted", { userId: "u1", amount: 10 });

    const withGap = [insertedRows[0], insertedRows[2]] as unknown as AuditableRow[];
    const result = verifyAuditLogChain(withGap);
    expect(result.valid).toBe(false);
    expect(result.brokenAtSequence).toBe(3);
  });

  it("detects reordered rows", async () => {
    await auditLog("auth.login", { userId: "u1" });
    await auditLog("course.enrolled", { userId: "u1", courseId: "c1" });

    const reordered = [insertedRows[1], insertedRows[0]] as unknown as AuditableRow[];
    const result = verifyAuditLogChain(reordered);
    expect(result.valid).toBe(false);
  });
});
