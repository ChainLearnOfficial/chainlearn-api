import * as StellarSdk from "@stellar/stellar-sdk";
import {
  getPlatformKeypair,
  getNetworkPassphrase,
  getSorobanServer,
} from "../config/stellar.js";
import { stellarClient } from "./client.js";
import { logger } from "../utils/logger.js";
import { StellarError, StellarClientError } from "../utils/errors.js";
import { toStellarClientError } from "./errors.js";
import { getRequestId } from "../utils/request-context.js";

import { sequenceCache } from "./sequence-cache.js";
import { withAccountLock } from "../utils/account-lock.js";
import { TimeoutError, isTransientError } from "../utils/resilience.js";

const MAX_SEQ_RETRIES = 3;

function isUncertainSubmitError(err: unknown): boolean {
  if (err instanceof TimeoutError) {
    return true;
  }
  if (err instanceof StellarClientError) {
    if (err.kind === "network" || err.httpStatus === 502 || err.httpStatus === 503 || err.httpStatus === 504) {
      return true;
    }
    if (err.cause instanceof Error && (err.cause instanceof TimeoutError || isTransientError(err.cause))) {
      return true;
    }
  }
  return err instanceof Error && isTransientError(err);
}

function withTxHash(err: unknown, txHash: string | undefined): StellarClientError {
  const base = err instanceof StellarClientError
    ? err
    : toStellarClientError(err, "Contract invocation failed");
  if (!txHash || base.txHash === txHash) {
    return base;
  }
  return new StellarClientError(base.message, base.kind, {
    httpStatus: base.httpStatus,
    resultCodes: base.resultCodes,
    sorobanError: base.sorobanError,
    txHash,
    cause: base.cause ?? err,
  });
}

/**
 * Detects if an error is a bad sequence error from Stellar.
 * Uses multiple detection methods for robustness across SDK versions.
 */
function isBadSeqError(err: StellarError): boolean {
  // Robust detection: a StellarClientError (#479) carries Horizon's parsed
  // result codes directly, no unsafe property access needed.
  if (err instanceof StellarClientError && err.resultCodes?.transaction === "tx_bad_seq") {
    return true;
  }

  // Robust detection: check Horizon response structure
  const unknownErr = err as unknown;
  if (
    unknownErr &&
    typeof unknownErr === "object" &&
    "response" in unknownErr
  ) {
    const response = (unknownErr as { response?: { status?: number; data?: { extras?: { result_codes?: { transaction?: string } } } } }).response;
    if (response?.status === 400) {
      const resultCodes = response?.data?.extras?.result_codes;
      if (resultCodes?.transaction === "tx_bad_seq") {
        return true;
      }
    }
  }

  return false;
}

/**
 * Build and submit a Soroban contract invocation transaction.
 */
export async function invokeContract(
  contractId: string,
  method: string,
  args: StellarSdk.xdr.ScVal[],
  signer?: StellarSdk.Keypair
): Promise<string> {
  const keypair = signer ?? getPlatformKeypair();
  const requestId = getRequestId();

  return withAccountLock(keypair.publicKey(), async () => {
    const contract = new StellarSdk.Contract(contractId);

    for (let attempt = 0; attempt < MAX_SEQ_RETRIES; attempt++) {
      try {
        const seqNum = await sequenceCache.getNextSequence(keypair.publicKey());
        const account = new StellarSdk.Account(keypair.publicKey(), seqNum);

        // Build an initial transaction for simulation; fee doesn't matter here.
        const txForSim = new StellarSdk.TransactionBuilder(account, {
          fee: StellarSdk.BASE_FEE,
          networkPassphrase: getNetworkPassphrase(),
        })
          .addOperation(contract.call(method, ...args))
          .setTimeout(60)
          .build();

        // Simulate first to avoid submitting doomed txs (signing before
        // simulation is wasted — assembleTransaction produces a new tx that
        // must be signed separately)
        const soroban = getSorobanServer();
        const simResult = await soroban.simulateTransaction(txForSim);
        if (StellarSdk.rpc.Api.isSimulationError(simResult)) {
          logger.error({ requestId, error: simResult.error }, "Simulation failed");
          throw new StellarClientError(`Simulation failed: ${simResult.error}`, "soroban", {
            sorobanError: simResult.error,
          });
        }

        // #218: Compute the total fee from the simulation result.
        // minResourceFee covers Soroban resource costs; BASE_FEE covers
        // ledger inclusion. A 20 % buffer absorbs fee-market fluctuations
        // between simulation and submission without over-paying significantly.
        const resourceFee = BigInt(
          (simResult as StellarSdk.rpc.Api.SimulateTransactionSuccessResponse)
            .minResourceFee ?? "0",
        );
        const inclusionFee = BigInt(StellarSdk.BASE_FEE);
        const totalFee = String(
          inclusionFee + (resourceFee * 120n) / 100n,
        );

        // Rebuild the transaction with the computed fee before assembling.
        const txWithFee = new StellarSdk.TransactionBuilder(account, {
          fee: totalFee,
          networkPassphrase: getNetworkPassphrase(),
        })
          .addOperation(contract.call(method, ...args))
          .setTimeout(60)
          .build();

        // Prepare the transaction with the simulation results
        const preparedTx = StellarSdk.rpc.assembleTransaction(txWithFee, simResult).build();
        preparedTx.sign(keypair);

        const txHash =
          typeof preparedTx.hash === "function"
            ? preparedTx.hash().toString("hex")
            : undefined;

        try {
          const result = await stellarClient.submitTransaction(preparedTx);
          return result.hash;
        } catch (submitErr) {
          const badSeq = submitErr instanceof StellarError && isBadSeqError(submitErr);
          const uncertain = isUncertainSubmitError(submitErr);

          if ((badSeq || uncertain) && txHash) {
            let txStatus: { status: "SUCCESS" | "FAILED" | "NOT_FOUND" };
            try {
              txStatus = await stellarClient.getTransaction(txHash);
            } catch (lookupErr) {
              logger.warn(
                { requestId, txHash, err: lookupErr },
                "Could not verify transaction status after submission error",
              );
              throw withTxHash(submitErr, txHash);
            }

            if (txStatus.status === "SUCCESS") {
              logger.info(
                { requestId, txHash },
                "Transaction confirmed on-chain despite submission error",
              );
              return txHash;
            }

            if (txStatus.status === "NOT_FOUND" && badSeq) {
              await sequenceCache.invalidate(keypair.publicKey());
              logger.warn(
                { requestId, attempt, txHash, err: submitErr },
                "Sequence number conflict and tx not found on-chain, retrying with fresh sequence",
              );
              continue;
            }

            // Either FAILED on-chain or uncertain timeout/network error where the
            // tx may still be in flight: never re-issue a fresh sequence.
            throw withTxHash(submitErr, txHash);
          }

          if (badSeq) {
            await sequenceCache.invalidate(keypair.publicKey());
            logger.warn({ requestId, attempt, err: submitErr }, "Sequence number conflict, retrying with fresh sequence");
            continue;
          }

          throw withTxHash(submitErr, txHash);
        }
      } catch (err) {
        if (err instanceof StellarError) throw err;
        throw toStellarClientError(err, "Contract invocation failed");
      }
    }
    throw new StellarClientError(
      `Failed after ${MAX_SEQ_RETRIES} attempts due to sequence conflicts`,
      "horizon",
    );
  });
}

