import { describe, it, expect } from "vitest";
import { envSchema } from "../../../src/config/index.js";

const validBaseEnv = {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://chainlearn_test:test_password@localhost:5432/chainlearn_test",
  JWT_SECRET: "test-secret-key-that-is-at-least-sixty-four-characters-long-for-tests",
  STELLAR_HORIZON_URL: "https://horizon-testnet.stellar.org",
  STELLAR_SOROBAN_RPC_URL: "https://soroban-testnet.stellar.org",
  STELLAR_PLATFORM_SECRET: "S" + "A".repeat(55),
  STELLAR_QUIZ_CONTRACT_ID: "test-quiz-contract",
  STELLAR_REWARD_CONTRACT_ID: "test-reward-contract",
  STELLAR_CREDENTIAL_CONTRACT_ID: "test-credential-contract",
};

describe("Numeric env var validation (#860)", () => {
  it("accepts valid positive integers for PORT, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS, and AI_TIMEOUT_MS", () => {
    const parsed = envSchema.safeParse({
      ...validBaseEnv,
      PORT: "8080",
      RATE_LIMIT_MAX: "250",
      RATE_LIMIT_WINDOW_MS: "30000",
      AI_TIMEOUT_MS: "15000",
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.PORT).toBe(8080);
      expect(parsed.data.RATE_LIMIT_MAX).toBe(250);
      expect(parsed.data.RATE_LIMIT_WINDOW_MS).toBe(30000);
      expect(parsed.data.AI_TIMEOUT_MS).toBe(15000);
    }
  });

  it.each(["0", "-1", "3.5", "65536"])(
    "rejects invalid PORT=%s",
    (invalidPort) => {
      const parsed = envSchema.safeParse({
        ...validBaseEnv,
        PORT: invalidPort,
      });
      expect(parsed.success).toBe(false);
    },
  );

  it.each(["0", "-5", "1.5"])(
    "rejects invalid RATE_LIMIT_MAX=%s",
    (invalidVal) => {
      const parsed = envSchema.safeParse({
        ...validBaseEnv,
        RATE_LIMIT_MAX: invalidVal,
      });
      expect(parsed.success).toBe(false);
    },
  );

  it.each(["0", "-1000", "12.5"])(
    "rejects invalid RATE_LIMIT_WINDOW_MS=%s",
    (invalidVal) => {
      const parsed = envSchema.safeParse({
        ...validBaseEnv,
        RATE_LIMIT_WINDOW_MS: invalidVal,
      });
      expect(parsed.success).toBe(false);
    },
  );

  it.each(["0", "-500", "99.9"])(
    "rejects invalid AI_TIMEOUT_MS=%s",
    (invalidVal) => {
      const parsed = envSchema.safeParse({
        ...validBaseEnv,
        AI_TIMEOUT_MS: invalidVal,
      });
      expect(parsed.success).toBe(false);
    },
  );
});
