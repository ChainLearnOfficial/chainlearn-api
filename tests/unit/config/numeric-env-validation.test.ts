import { describe, it, expect } from "vitest";
import { envSchema } from "../../../src/config/index.js";

const BASE_ENV = {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://user:pass@localhost:5432/chainlearn_test",
  JWT_SECRET: "a".repeat(64),
  STELLAR_HORIZON_URL: "https://horizon-testnet.stellar.org",
  STELLAR_SOROBAN_RPC_URL: "https://soroban-testnet.stellar.org",
  STELLAR_PLATFORM_SECRET: "S" + "A".repeat(55),
  STELLAR_QUIZ_CONTRACT_ID: "CQUIZ",
  STELLAR_REWARD_CONTRACT_ID: "CREWARD",
  STELLAR_CREDENTIAL_CONTRACT_ID: "CCRED",
};

describe("numeric env var validation (#860)", () => {
  describe("PORT", () => {
    it.each(["0", "-1", "3000.5", "65536", "100000"])("rejects invalid PORT=%s", (PORT) => {
      const res = envSchema.safeParse({ ...BASE_ENV, PORT });
      expect(res.success).toBe(false);
    });

    it.each(["1", "3000", "65535"])("accepts valid PORT=%s", (PORT) => {
      const res = envSchema.safeParse({ ...BASE_ENV, PORT });
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.PORT).toBe(Number(PORT));
      }
    });
  });

  describe.each(["RATE_LIMIT_MAX", "RATE_LIMIT_WINDOW_MS", "AI_TIMEOUT_MS"] as const)(
    "%s",
    (key) => {
      it.each(["0", "-5", "12.5"])("rejects non-positive or non-integer value %s", (val) => {
        const res = envSchema.safeParse({ ...BASE_ENV, [key]: val });
        expect(res.success).toBe(false);
      });

      it("accepts a positive integer value", () => {
        const res = envSchema.safeParse({ ...BASE_ENV, [key]: "250" });
        expect(res.success).toBe(true);
        if (res.success) {
          expect(res.data[key]).toBe(250);
        }
      });
    },
  );
});
