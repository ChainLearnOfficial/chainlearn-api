import { describe, it, expect, vi, beforeEach } from "vitest";

const store = new Map<string, string>();

vi.mock("../../../src/config/redis.js", () => ({
  redis: {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    setex: vi.fn(async (key: string, _ttl: number, value: string) => {
      store.set(key, value);
      return "OK";
    }),
    del: vi.fn(async (...keys: string[]) => {
      let count = 0;
      for (const k of keys) {
        if (store.delete(k)) count++;
      }
      return count;
    }),
  },
}));

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { cacheGetOrSet } from "../../../src/cache/index.js";

describe("cacheGetOrSet null and falsy value handling", () => {
  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
  });

  it("caches null results and serves them on subsequent calls without re-fetching", async () => {
    const fetchFn = vi.fn().mockResolvedValue(null);

    const first = await cacheGetOrSet("users", "chainlearn:users:missing", fetchFn, 60);
    const second = await cacheGetOrSet("users", "chainlearn:users:missing", fetchFn, 60);

    expect(first).toBeNull();
    expect(second).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("caches falsy values (false, 0, empty string) without treating them as misses", async () => {
    const fetchFalse = vi.fn().mockResolvedValue(false);
    const fetchZero = vi.fn().mockResolvedValue(0);
    const fetchEmpty = vi.fn().mockResolvedValue("");

    expect(await cacheGetOrSet("ns", "k:false", fetchFalse)).toBe(false);
    expect(await cacheGetOrSet("ns", "k:false", fetchFalse)).toBe(false);
    expect(fetchFalse).toHaveBeenCalledTimes(1);

    expect(await cacheGetOrSet("ns", "k:zero", fetchZero)).toBe(0);
    expect(await cacheGetOrSet("ns", "k:zero", fetchZero)).toBe(0);
    expect(fetchZero).toHaveBeenCalledTimes(1);

    expect(await cacheGetOrSet("ns", "k:empty", fetchEmpty)).toBe("");
    expect(await cacheGetOrSet("ns", "k:empty", fetchEmpty)).toBe("");
    expect(fetchEmpty).toHaveBeenCalledTimes(1);
  });

  it("invokes fetchFn when key is genuinely missing", async () => {
    const fetchFn = vi.fn().mockResolvedValue({ ok: true });

    const value = await cacheGetOrSet("ns", "k:obj", fetchFn);
    expect(value).toEqual({ ok: true });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
