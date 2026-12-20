import { describe, it, expect, vi } from "vitest";

vi.mock("../../../src/config/redis.js", () => ({
  redis: { get: vi.fn(), setex: vi.fn() },
}));
vi.mock("../../../src/config/database.js", () => ({
  db: { query: { users: { findFirst: vi.fn() } } },
}));

import { adminGuard } from "../../../src/middleware/auth.js";
import { ForbiddenError, UnauthorizedError } from "../../../src/utils/errors.js";

describe("adminGuard", () => {
  it("throws UnauthorizedError (401) instead of TypeError when authUser is missing", async () => {
    const request = {} as any;
    const reply = {} as any;

    await expect(adminGuard(request, reply)).rejects.toThrow(UnauthorizedError);
  });

  it("throws ForbiddenError (403) when authUser is not an admin", async () => {
    const request = {
      authUser: { id: "u1", stellarAddress: "G...", isAdmin: false },
    } as any;
    const reply = {} as any;

    await expect(adminGuard(request, reply)).rejects.toThrow(ForbiddenError);
  });

  it("allows request when authUser is an admin", async () => {
    const request = {
      authUser: { id: "u1", stellarAddress: "G...", isAdmin: true },
    } as any;
    const reply = {} as any;

    await expect(adminGuard(request, reply)).resolves.toBeUndefined();
  });
});
