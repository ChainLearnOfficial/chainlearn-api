import { asc, desc, isNotNull, sql } from "drizzle-orm";
import { logger } from "../utils/logger.js";
import { db } from "../config/database.js";
import { auditLogs } from "../database/schema.js";
import { getRequestId } from "../utils/request-context.js";
import { sha256Hash } from "../utils/crypto.js";

// ─── Types ───────────────────────────────────────────────────────────────────

export type AuditEvent =
  | "quiz.submitted"
  | "quiz.retried"
  | "reward.claimed"
  | "reward.queued"
  | "reward.pending_confirmation"
  | "credential.minted"
  | "auth.login"
  | "auth.login_failed"
  | "course.enrolled"
  | "course.shared"
  | "course.referral_enrolled"
  | "course.created"
  | "course.updated"
  | "course.draft_saved"
  | "course.deleted"
  | "course.published"
  | "course.duplicated"
  | "course.cloned"
  | "course.reviewed"
  | "course.reported"
  | "course.imported"
  | "course.archived"
  | "course.enrollment_dropped"
  | "course.waitlist.joined"
  | "course.waitlist.left"
  | "course.waitlist.notified"
  | "user.account_deleted"
  | "user.data_exported"
  | "user.banned"
  | "user.unbanned"
  | "course.module.created"
  | "course.module.updated"
  | "course.module.deleted"
  | "course.module.reordered"
  | "course.quiz.created"
  | "course.quiz.updated"
  | "course.quiz.deleted"
  | "course.quiz.question.added"
  | "course.module.content.created"
  | "course.module.content.updated"
  | "course.module.content.deleted"
  | "course.module.content.reordered"
  | "badge.created"
  | "badge.updated"
  | "badge.deleted"
  | "badge.awarded"
  | "quiz.feedback.submitted"
  | "credits.granted"
  | "credits.deducted"
  | "announcement.created"
  | "announcement.updated"
  | "announcement.deleted"
  | "webhook.created"
  | "webhook.updated"
  | "webhook.deleted"
  | "webhook.secret_rotated"
  | "rate_limit.exceeded"
  | "cache.invalidated"
  | "auth.lockout_triggered";

export interface AuditFields {
  userId?: string;
  submissionId?: string;
  credentialId?: string;
  courseId?: string;
  moduleId?: string;
  moduleIds?: string[];
  quizId?: string;
  questionCount?: number;
  submissionsDeleted?: number;
  claimedRewardsDeleted?: number;
  contentId?: string;
  contentIds?: string[];
  badgeId?: string;
  badgeType?: string;
  badgeName?: string;
  /** Why a report was filed, or why credits were granted or deducted. */
  reportId?: string;
  reason?: string;
  txHash?: string | null;
  amount?: number;
  score?: number;
  total?: number;
  passed?: boolean;
  queued?: boolean;
  ip?: string;
  userAgent?: string;
  requestId?: string;
  contentHashMatch?: boolean;
  onChainContentHash?: string | null;
  storedContentHash?: string | null;
  webhookId?: string;
  position?: number;
  previousPosition?: number;
  url?: string;
  events?: string[];
  changes?: string[];
  rating?: number;
  sourceCourseId?: string;
  moduleCount?: number;
  quizCount?: number;
  announcementId?: string;
  priority?: string;
  /** Operator-supplied promotion or external reference for a credit change. */
  reference?: string;
  /**
   * The user who performed the action — for admin mutations, the admin
   * (#806). Also written to the indexed audit_logs.actor_id column.
   */
  actorId?: string;
  /** When the ban being lifted was originally applied (user.unbanned). */
  bannedAt?: string;
  /** Prior values of the fields an update changed (#806). */
  before?: Record<string, unknown>;
  /** New values of the fields an update changed (#806). */
  after?: Record<string, unknown>;
  creditsBefore?: number;
  creditsAfter?: number;
  method?: string;
  stellarAddress?: string;
}

export const GENESIS_AUDIT_HASH = "0".repeat(64);
const AUDIT_CHAIN_LOCK_KEY = 0x61756469; // 'audi' advisory lock key

/**
 * Deterministic JSON serialization so PostgreSQL JSONB key reordering
 * does not alter the computed row hash.
 */
function canonicalizeJson(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  const entries = keys.map(
    (key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`,
  );
  return `{${entries.join(",")}}`;
}

export interface AuditHashInput {
  prevHash: string;
  event: string;
  fields: unknown;
  actorId: string | null;
}

export function computeAuditRowHash(input: AuditHashInput): string {
  const payload = canonicalizeJson({
    prevHash: input.prevHash,
    event: input.event,
    fields: input.fields ?? null,
    actorId: input.actorId ?? null,
  });
  return sha256Hash(payload);
}

export interface AuditableRow {
  id: string;
  event: string;
  fields: unknown;
  actorId: string | null;
  sequenceNumber?: number | null;
  prevHash: string | null;
  rowHash: string | null;
}

export interface AuditChainVerificationResult {
  valid: boolean;
  checkedCount: number;
  brokenAtId?: string;
  brokenAtSequence?: number;
  reason?: string;
}

/**
 * Verify an ordered (ascending sequence) slice of audit log rows.
 * Detects modified payloads, forged hashes, deleted rows (sequence gaps),
 * and reordered rows.
 */
export function verifyAuditLogChain(
  rows: readonly AuditableRow[],
): AuditChainVerificationResult {
  let expectedPrevHash = GENESIS_AUDIT_HASH;
  let lastSequence: number | null = null;
  let checkedCount = 0;

  for (const row of rows) {
    if (row.rowHash === null && row.prevHash === null) {
      // Pre-migration legacy row without hash metadata.
      if (row.sequenceNumber != null) {
        if (lastSequence !== null && row.sequenceNumber !== lastSequence + 1) {
          return {
            valid: false,
            checkedCount,
            brokenAtId: row.id,
            brokenAtSequence: row.sequenceNumber,
            reason: `Sequence gap or reordering detected: expected ${lastSequence + 1}, got ${row.sequenceNumber}`,
          };
        }
        lastSequence = row.sequenceNumber;
      }
      continue;
    }

    if (row.sequenceNumber != null) {
      if (lastSequence !== null && row.sequenceNumber !== lastSequence + 1) {
        return {
          valid: false,
          checkedCount,
          brokenAtId: row.id,
          brokenAtSequence: row.sequenceNumber,
          reason: `Sequence gap or reordering detected: expected ${lastSequence + 1}, got ${row.sequenceNumber}`,
        };
      }
      lastSequence = row.sequenceNumber;
    }

    if (row.prevHash !== expectedPrevHash) {
      return {
        valid: false,
        checkedCount,
        brokenAtId: row.id,
        brokenAtSequence: row.sequenceNumber ?? undefined,
        reason: "Previous hash mismatch",
      };
    }

    const expectedRowHash = computeAuditRowHash({
      prevHash: row.prevHash,
      event: row.event,
      fields: row.fields,
      actorId: row.actorId,
    });

    if (row.rowHash !== expectedRowHash) {
      return {
        valid: false,
        checkedCount,
        brokenAtId: row.id,
        brokenAtSequence: row.sequenceNumber ?? undefined,
        reason: "Row hash mismatch",
      };
    }

    expectedPrevHash = row.rowHash;
    checkedCount += 1;
  }

  return { valid: true, checkedCount };
}

/**
 * Query hashed audit log rows in sequence order and verify chain integrity.
 */
export async function verifyAuditLogIntegrity(
  limit?: number,
): Promise<AuditChainVerificationResult> {
  const baseQuery = db
    .select({
      id: auditLogs.id,
      event: auditLogs.event,
      fields: auditLogs.fields,
      actorId: auditLogs.actorId,
      sequenceNumber: auditLogs.sequenceNumber,
      prevHash: auditLogs.prevHash,
      rowHash: auditLogs.rowHash,
    })
    .from(auditLogs)
    .where(isNotNull(auditLogs.rowHash))
    .orderBy(asc(auditLogs.sequenceNumber));

  const rows = limit !== undefined ? await baseQuery.limit(limit) : await baseQuery;
  return verifyAuditLogChain(rows);
}

async function insertChainedAuditRow(
  event: AuditEvent,
  auditFields: Record<string, unknown>,
  actorId: string | null,
): Promise<void> {
  if (typeof db.transaction === "function") {
    await db.transaction(async (tx) => {
      // Serialize chain tail reads so concurrent writers cannot fork prev_hash.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${AUDIT_CHAIN_LOCK_KEY})`);
      const [latest] = await tx
        .select({ rowHash: auditLogs.rowHash })
        .from(auditLogs)
        .where(isNotNull(auditLogs.rowHash))
        .orderBy(desc(auditLogs.sequenceNumber))
        .limit(1);

      const prevHash = latest?.rowHash ?? GENESIS_AUDIT_HASH;
      const rowHash = computeAuditRowHash({
        prevHash,
        event,
        fields: auditFields,
        actorId,
      });

      await tx.insert(auditLogs).values({
        event,
        fields: auditFields,
        actorId,
        prevHash,
        rowHash,
      });
    });
    return;
  }

  // Fallback for unit tests that mock only db.insert without db.transaction.
  const prevHash = GENESIS_AUDIT_HASH;
  const rowHash = computeAuditRowHash({
    prevHash,
    event,
    fields: auditFields,
    actorId,
  });
  await db.insert(auditLogs).values({
    event,
    fields: auditFields,
    actorId,
    prevHash,
    rowHash,
  });
}

export async function auditLog(
  event: AuditEvent,
  fields: AuditFields,
): Promise<void> {
  const auditFields = { requestId: getRequestId(), ...fields };
  const actorId = fields.actorId ?? null;
  logger.info({ audit: true, event, ...auditFields }, `audit: ${event}`);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await insertChainedAuditRow(event, auditFields, actorId);
      return;
    } catch (err) {
      if (attempt < 2) {
        await new Promise((resolve) =>
          setTimeout(resolve, 100 * (attempt + 1)),
        );
        continue;
      }
      logger.error({ err }, "Failed to persist audit log after 3 attempts");
      process.stdout.write(
        JSON.stringify({
          audit: true,
          event,
          ...auditFields,
          persistError: String(err),
        }) + "\n",
      );
    }
  }
}
