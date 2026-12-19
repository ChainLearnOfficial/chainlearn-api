import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../src/config/database.js", () => {
  const mockDb = {
    update: vi.fn(),
    select: vi.fn(),
    transaction: vi.fn(),
  };
  return { db: mockDb };
});

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/cache/index.js", () => ({
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
  cacheKey: (...parts: (string | number)[]) => parts.join(":"),
  cacheKeyPattern: (...parts: (string | number)[]) => `${parts.join(":")}:*`,
}));

import { db } from "../../../src/config/database.js";
import { auditLog } from "../../../src/audit/index.js";
import { adminUsersService } from "../../../src/modules/admin/admin-users.service.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../../../src/utils/errors.js";

const mockDb = vi.mocked(db) as unknown as {
  update: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
  transaction: ReturnType<typeof vi.fn>;
};

function updateChain(returningResult: unknown[]) {
  const chain: any = {};
  chain.set = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockReturnValue(chain);
  chain.returning = vi.fn().mockResolvedValue(returningResult);
  return chain;
}

function selectChain(result: unknown[]) {
  const chain: any = {};
  chain.from = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockResolvedValue(result);
  return chain;
}

/**
 * Wire db.transaction to run its callback against a tx whose selects
 * resolve, in order, to `selects`, and whose update resolves to `updated`.
 */
function mockTransaction(selects: unknown[][], updated: unknown[] = []) {
  const tx: any = {
    execute: vi.fn().mockResolvedValue(undefined),
    select: vi.fn(),
    update: vi.fn().mockReturnValue(updateChain(updated)),
  };
  for (const result of selects) {
    tx.select.mockReturnValueOnce(selectChain(result));
  }
  mockDb.transaction.mockImplementation(async (cb: (t: unknown) => unknown) =>
    cb(tx),
  );
  return tx;
}

const ADMIN = "admin-1";
const TARGET = "user-2";

describe("AdminUsersService.banUser guards (#811)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects an admin banning themselves before touching the database", async () => {
    await expect(
      adminUsersService.banUser(ADMIN, "oops", ADMIN),
    ).rejects.toThrow(ForbiddenError);
    expect(mockDb.transaction).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it("404s for a missing or soft-deleted user", async () => {
    mockTransaction([[]]);
    await expect(
      adminUsersService.banUser(TARGET, "spam", ADMIN),
    ).rejects.toThrow(NotFoundError);
  });

  it("rejects a duplicate ban with 409 and never issues the UPDATE", async () => {
    const tx = mockTransaction([
      [{ id: TARGET, isAdmin: false, bannedAt: new Date("2026-01-01") }],
    ]);

    await expect(
      adminUsersService.banUser(TARGET, "second reason", ADMIN),
    ).rejects.toThrow(ConflictError);
    expect(tx.update).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it("rejects banning the last remaining other admin", async () => {
    const tx = mockTransaction([
      [{ id: TARGET, isAdmin: true, bannedAt: null }],
      [{ value: 0 }],
    ]);

    await expect(
      adminUsersService.banUser(TARGET, "hostile", ADMIN),
    ).rejects.toThrow("Cannot ban the last remaining other admin");
    expect(tx.update).not.toHaveBeenCalled();
  });

  it("allows banning an admin when another admin besides the actor remains", async () => {
    const bannedAt = new Date();
    mockTransaction(
      [[{ id: TARGET, isAdmin: true, bannedAt: null }], [{ value: 1 }]],
      [{ bannedAt }],
    );

    await expect(
      adminUsersService.banUser(TARGET, "compromised", ADMIN),
    ).resolves.toEqual({ bannedAt });
  });

  it("bans a regular user and writes a user.banned audit entry", async () => {
    const bannedAt = new Date();
    const tx = mockTransaction(
      [[{ id: TARGET, isAdmin: false, bannedAt: null }]],
      [{ bannedAt }],
    );

    await adminUsersService.banUser(TARGET, "spam", ADMIN);

    // No admin count needed for a non-admin target.
    expect(tx.select).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith("user.banned", {
      userId: TARGET,
      actorId: ADMIN,
      reason: "spam",
    });
  });

  it("returns 409 when a concurrent ban wins the conditional UPDATE", async () => {
    mockTransaction([[{ id: TARGET, isAdmin: false, bannedAt: null }]], []);

    await expect(
      adminUsersService.banUser(TARGET, "spam", ADMIN),
    ).rejects.toThrow(ConflictError);
    expect(auditLog).not.toHaveBeenCalled();
  });
});

describe("AdminUsersService.unbanUser (#811)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("clears the ban and audits the original reason and timestamp", async () => {
    const bannedAt = new Date("2026-01-01T00:00:00Z");
    mockDb.select.mockReturnValue(
      selectChain([{ bannedAt, banReason: "spam" }]),
    );
    mockDb.update.mockReturnValue(updateChain([{ id: TARGET }]));

    await adminUsersService.unbanUser(TARGET, ADMIN);

    expect(auditLog).toHaveBeenCalledWith("user.unbanned", {
      userId: TARGET,
      actorId: ADMIN,
      reason: "spam",
      bannedAt: bannedAt.toISOString(),
    });
  });

  it("404s for a missing or soft-deleted user", async () => {
    mockDb.select.mockReturnValue(selectChain([]));
    await expect(adminUsersService.unbanUser(TARGET, ADMIN)).rejects.toThrow(
      NotFoundError,
    );
  });

  it("409s when the user is not banned", async () => {
    mockDb.select.mockReturnValue(
      selectChain([{ bannedAt: null, banReason: null }]),
    );
    await expect(adminUsersService.unbanUser(TARGET, ADMIN)).rejects.toThrow(
      ConflictError,
    );
    expect(mockDb.update).not.toHaveBeenCalled();
  });
});

describe("Admin credit self-targeting guard (#813)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects a self-grant before any write or audit entry", async () => {
    await expect(
      adminUsersService.grantCredits(ADMIN, 1000, "bonus", undefined, ADMIN),
    ).rejects.toThrow(ForbiddenError);
    expect(mockDb.update).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it("rejects a self-deduct before any read, write, or audit entry", async () => {
    await expect(
      adminUsersService.deductCredits(ADMIN, 10, "fix", undefined, ADMIN),
    ).rejects.toThrow(/another admin must perform this operation/);
    expect(mockDb.select).not.toHaveBeenCalled();
    expect(mockDb.update).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it("still grants credits to a different user", async () => {
    mockDb.update.mockReturnValue(updateChain([{ id: TARGET, credits: 150 }]));

    const result = await adminUsersService.grantCredits(
      TARGET,
      50,
      "promo",
      undefined,
      ADMIN,
    );

    expect(result.creditsAfter).toBe(150);
    expect(auditLog).toHaveBeenCalledWith(
      "credits.granted",
      expect.objectContaining({ userId: TARGET, actorId: ADMIN }),
    );
  });
});
