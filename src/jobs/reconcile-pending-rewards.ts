// #207 — Reconciliation job for bad_seq pending reward claims.
//
// When a Stellar transaction fails with bad_seq the submission is marked
// rewardPending=true with txHash="pending_indexer_confirmation".  Without this
// job those submissions stay pending forever and users never receive credits.
//
// This job runs every RECONCILE_INTERVAL_MS.  For each pending submission it
// checks the actual transaction status on Horizon.
//   • Confirmed on-chain  → grant credits, rewardClaimed=true, rewardPending=false
//   • Not found / failed  → rewardPending=false, rewardFailed=true (allow retry)
//   • Horizon unreachable → skip and try again next tick

import { eq, and, isNotNull, isNull, lt, ne } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { db } from "../config/database.js";
import { quizSubmissions, users } from "../database/schema.js";
import { stellarClient } from "../stellar/client.js";
import { logger } from "../utils/logger.js";
import crypto from "node:crypto";
import { dispatchWebhook } from "../services/webhook-dispatcher.js";

const RECONCILE_INTERVAL_MS = 5 * 60 * 1_000; // 5 minutes
const BATCH_LIMIT = 50;
const REWARD_AMOUNT = 10;
export const STALE_PENDING_THRESHOLD_MS = 15 * 60 * 1_000; // 15 minutes

/**
 * Sweep submissions stranded in `rewardPending = true` with `txHash = NULL`
 * (e.g. process crashed between phase 1 pending-mark and Stellar submit /
 * finalize). Resets them to `rewardPending = false, rewardFailed = false`
 * so `claimReward` or `recoverLostJobs` can retry them (#858).
 */
export async function sweepStalePendingRewards(
  thresholdMs: number = STALE_PENDING_THRESHOLD_MS,
): Promise<number> {
  const cutoff = new Date(Date.now() - thresholdMs);
  const stalePending = await db
    .select({ id: quizSubmissions.id })
    .from(quizSubmissions)
    .where(
      and(
        eq(quizSubmissions.rewardPending, true),
        eq(quizSubmissions.rewardClaimed, false),
        isNull(quizSubmissions.txHash),
        lt(quizSubmissions.submittedAt, cutoff),
      ),
    )
    .limit(BATCH_LIMIT);

  for (const row of stalePending) {
    await db
      .update(quizSubmissions)
      .set({ rewardPending: false, rewardFailed: false })
      .where(
        and(
          eq(quizSubmissions.id, row.id),
          eq(quizSubmissions.rewardPending, true),
          eq(quizSubmissions.rewardClaimed, false),
          isNull(quizSubmissions.txHash),
        ),
      );
  }

  if (stalePending.length > 0) {
    logger.warn(
      { count: stalePending.length, thresholdMs },
      "Released stale pending reward submissions with NULL txHash for retry",
    );
  }

  return stalePending.length;
}

export async function reconcilePendingRewards(): Promise<void> {
  let reconciled = 0;
  let failed = 0;

  try {
    const pending = await db
      .select()
      .from(quizSubmissions)
      .where(
        and(
          eq(quizSubmissions.rewardPending, true),
          eq(quizSubmissions.rewardClaimed, false),
          isNotNull(quizSubmissions.txHash),
          ne(quizSubmissions.txHash, "pending_indexer_confirmation")
        )
      )
      .limit(BATCH_LIMIT);

    // Also reconcile entries whose txHash IS "pending_indexer_confirmation"
    // (bad_seq path — these need to be re-queued as failed so they can retry).
    const badSeqPending = await db
      .select()
      .from(quizSubmissions)
      .where(
        and(
          eq(quizSubmissions.rewardPending, true),
          eq(quizSubmissions.rewardClaimed, false),
          eq(quizSubmissions.txHash, "pending_indexer_confirmation")
        )
      )
      .limit(BATCH_LIMIT);

    // Reconcile submissions with real txHashes by checking Horizon.
    await Promise.allSettled(
      pending.map(async (submission) => {
        try {
          const txResult = await stellarClient.getTransaction(submission.txHash!);

          if (txResult.status === "SUCCESS") {
            // Use the amount persisted at claim time; fall back to the module
            // constant only for rows written before the rewardAmount column
            // existed (mirrors reward.service.ts lines 538/558/626).
            const amount = submission.rewardAmount ?? REWARD_AMOUNT;

            await db.transaction(async (tx) => {
              // Re-check rewardClaimed inside the transaction so that two
              // concurrent reconcile ticks (or two replicas) that both saw
              // rewardClaimed=false in the SELECT cannot both commit credits.
              // The second UPDATE matches 0 rows and credits are granted once.
              const updated = await tx
                .update(quizSubmissions)
                .set({ rewardClaimed: true, rewardPending: false })
                .where(
                  and(
                    eq(quizSubmissions.id, submission.id),
                    eq(quizSubmissions.rewardClaimed, false)
                  )
                )
                .returning({ id: quizSubmissions.id });

              if (updated.length === 0) {
                // Another tick already claimed this row — skip the credit.
                return;
              }

              await tx
                .update(users)
                .set({ credits: sql`${users.credits} + ${amount}` })
                .where(eq(users.id, submission.userId));
            });
            reconciled++;
            logger.info({ submissionId: submission.id, txHash: submission.txHash }, "Pending reward confirmed on-chain");
            try {
              await dispatchWebhook({
                id: crypto.randomUUID(),
                event: "reward.claimed",
                timestamp: new Date(),
                data: {
                  userId: submission.userId,
                  submissionId: submission.id,
                  txHash: submission.txHash,
                  amount: REWARD_AMOUNT,
                },
              });
            } catch (err) {
              logger.error({ err, submissionId: submission.id }, "Failed to dispatch reward webhook");
            }
          } else if (txResult.status === "NOT_FOUND") {
            // Transaction is still being indexed by Soroban — leave it pending
            // so the next reconcile tick picks it up again.
            logger.info({ submissionId: submission.id }, "Reward tx not yet indexed — will retry next tick");
          } else {
            // Transaction definitively failed on-chain.
            await db
              .update(quizSubmissions)
              .set({ rewardPending: false, rewardFailed: true })
              .where(eq(quizSubmissions.id, submission.id));
            failed++;
            logger.warn({ submissionId: submission.id, status: txResult.status }, "Pending reward tx failed on-chain — marking failed");
          }
        } catch (err) {
          // Horizon unreachable — leave pending, retry next tick.
          logger.error({ err, submissionId: submission.id }, "Could not check tx status; will retry next reconcile tick");
        }
      })
    );

    // Release bad_seq entries back to retry-eligible state.
    if (badSeqPending.length > 0) {
      const ids = badSeqPending.map((s) => s.id);
      for (const id of ids) {
        await db
          .update(quizSubmissions)
          .set({ rewardPending: false, rewardFailed: false, txHash: null })
          .where(eq(quizSubmissions.id, id));
      }
      logger.info({ count: badSeqPending.length }, "Released bad_seq pending submissions for retry");
    }

    const staleReleased = await sweepStalePendingRewards();

    if (
      reconciled > 0 ||
      failed > 0 ||
      badSeqPending.length > 0 ||
      staleReleased > 0
    ) {
      logger.info(
        {
          reconciled,
          failed,
          requeued: badSeqPending.length,
          staleReleased,
        },
        "Reconcile tick complete",
      );
    }
  } catch (err) {
    logger.error({ err }, "Reconcile pending rewards job failed");
  }
}

let reconcileInterval: ReturnType<typeof setInterval> | null = null;

export function startReconciliationJob(): void {
  if (reconcileInterval) return;

  // Run immediately on startup, then on schedule.
  reconcilePendingRewards().catch((err) =>
    logger.error({ err }, "Initial reconciliation run failed")
  );

  reconcileInterval = setInterval(reconcilePendingRewards, RECONCILE_INTERVAL_MS);
  logger.info({ intervalMs: RECONCILE_INTERVAL_MS }, "Pending reward reconciliation job started");
}

export function stopReconciliationJob(): void {
  if (reconcileInterval) {
    clearInterval(reconcileInterval);
    reconcileInterval = null;
  }
  logger.info("Pending reward reconciliation job stopped");
}
