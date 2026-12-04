import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockHorizon, mockSoroban, mockStellarRetryExecute } = vi.hoisted(() => ({
  mockHorizon: {
    loadAccount: vi.fn(),
    submitTransaction: vi.fn(),
  },
  mockSoroban: {
    getTransaction: vi.fn(),
  },
  mockStellarRetryExecute: vi.fn((fn: () => unknown) => fn()),
}));

vi.mock("../../../src/config/stellar.js", () => ({
  getHorizonServer: vi.fn(() => mockHorizon),
  getSorobanServer: vi.fn(() => mockSoroban),
  getNetworkPassphrase: vi.fn(() => "Test SDF Network ; September 2015"),
}));

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../../src/stellar/resilience.js", () => ({
  stellarRetry: {
    execute: mockStellarRetryExecute,
  },
  circuitBreakerExecute: vi.fn((fn, _operation) => fn()),
  withTimeout: vi.fn((promise) => promise),
}));

import { StellarClient } from "../../../src/stellar/client.js";
import { StellarError, StellarClientError } from "../../../src/utils/errors.js";
import * as StellarSdk from "@stellar/stellar-sdk";

describe("StellarClient", () => {
  let client: StellarClient;

  beforeEach(() => {
    vi.clearAllMocks();
    client = new StellarClient();
  });

  describe("getAccount", () => {
    it("should load account successfully", async () => {
      const mockAccount = { id: "GABC123", sequence: "12345" };
      mockHorizon.loadAccount.mockResolvedValue(mockAccount);

      const result = await client.getAccount("GABC123");

      expect(result).toEqual(mockAccount);
      expect(mockHorizon.loadAccount).toHaveBeenCalledWith("GABC123");
    });

    it("should throw StellarError when account not found", async () => {
      mockHorizon.loadAccount.mockRejectedValue(new Error("Not found"));

      await expect(client.getAccount("GINVALID")).rejects.toThrow(StellarError);
    });
  });

  describe("submitTransaction", () => {
    it("should submit transaction successfully", async () => {
      const mockTx = { sign: vi.fn() } as any;
      const mockResponse = { hash: "tx-hash-abc", successful: true };
      mockHorizon.submitTransaction.mockResolvedValue(mockResponse);

      const result = await client.submitTransaction(mockTx);

      expect(result).toEqual(mockResponse);
      expect(mockHorizon.submitTransaction).toHaveBeenCalledWith(mockTx);
    });

    it("should throw StellarError on transaction failure", async () => {
      const mockTx = { sign: vi.fn() } as any;
      const error = {
        response: {
          data: {
            extras: {
              result_codes: { transaction: "tx_failed" },
              envelope_xdr: "xdr-data",
            },
          },
        },
      };
      mockHorizon.submitTransaction.mockRejectedValue(error);

      await expect(client.submitTransaction(mockTx)).rejects.toThrow(StellarError);
    });

    it("does not use stellarRetry and preserves deterministic txHash on failure", async () => {
      const mockTx = {
        sign: vi.fn(),
        hash: vi.fn(() => Buffer.from("abcd1234", "hex")),
      } as any;
      mockHorizon.submitTransaction.mockRejectedValue(new Error("socket hang up"));

      await expect(client.submitTransaction(mockTx)).rejects.toMatchObject({
        txHash: "abcd1234",
      });
      expect(mockStellarRetryExecute).not.toHaveBeenCalled();
      expect(mockHorizon.submitTransaction).toHaveBeenCalledTimes(1);
    });
  });

  describe("getTransaction", () => {
    it("returns NOT_FOUND when Soroban RPC reports NOT_FOUND", async () => {
      mockSoroban.getTransaction.mockResolvedValue({
        status: StellarSdk.rpc.Api.GetTransactionStatus.NOT_FOUND,
      });

      const result = await client.getTransaction("abcd1234");
      expect(result).toEqual({ status: "NOT_FOUND" });
    });
  });
});
