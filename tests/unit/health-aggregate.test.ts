import { describe, it, expect, vi, beforeEach } from "vitest";

const { dbExecuteMock, redisPingMock, horizonRootMock, sorobanHealthMock } = vi.hoisted(() => ({
  dbExecuteMock: vi.fn(),
  redisPingMock: vi.fn(),
  horizonRootMock: vi.fn(),
  sorobanHealthMock: vi.fn(),
}));

vi.mock("../../../src/config/database.js", () => ({
  db: { execute: dbExecuteMock },
  pool: {},
}));
vi.mock("../../../src/config/redis.js", () => ({
  redis: { ping: redisPingMock },
}));
vi.mock("../../../src/stellar/client.js", () => ({
  stellarClient: {
    getHorizonServer: () => ({ root: horizonRootMock }),
    checkSorobanHealth: sorobanHealthMock,
  },
}));
vi.mock("../../../src/metrics/index.js", () => ({
  dependencyHealthCheckSeconds: { observe: vi.fn() },
  registry: {},
  setupInfraMetrics: vi.fn(),
}));

import { runAggregateHealthChecks } from "../../../src/server.js";

describe("runAggregateHealthChecks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbExecuteMock.mockResolvedValue([1]);
    redisPingMock.mockResolvedValue("PONG");
    horizonRootMock.mockResolvedValue({});
    sorobanHealthMock.mockResolvedValue({});
  });

  it("reports allHealthy true when all dependencies respond within timeout", async () => {
    const result = await runAggregateHealthChecks(100);

    expect(result).toEqual({
      allHealthy: true,
      checks: {
        database: "ok",
        redis: "ok",
        horizon: "ok",
        soroban: "ok",
      },
    });
  });

  it("bounds hung dependency checks and returns error/unhealthy instead of hanging", async () => {
    horizonRootMock.mockImplementation(() => new Promise(() => {}));

    const result = await runAggregateHealthChecks(50);

    expect(result.allHealthy).toBe(false);
    expect(result.checks).toEqual({
      database: "ok",
      redis: "ok",
      horizon: "error",
      soroban: "ok",
    });
  });
});
