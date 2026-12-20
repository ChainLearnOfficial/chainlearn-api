import { describe, it, expect, vi, beforeEach } from "vitest";

const { rows, locks, insertErrorRef, mockDb } = vi.hoisted(() => {
  const waitlistRows: Array<{ userId: string; courseId: string; position: number }> = [];
  const lockChains = new Map<string, Promise<void>>();
  const errRef: { current: unknown } = { current: null };

  const dbObj = {
    select: vi.fn(() => {
      let table: unknown = null;
      const chain: any = {
        from: vi.fn((t: unknown) => {
          table = t;
          return chain;
        }),
        where: vi.fn(async () => {
          if ((table as { __name?: string })?.__name === "courses") {
            return [{ id: "course-1", isActive: true }];
          }
          const maxPos = waitlistRows.reduce((m, r) => Math.max(m, r.position), 0);
          return [{ maxPos }];
        }),
      };
      return chain;
    }),
    query: {
      enrollments: { findFirst: vi.fn().mockResolvedValue(null) },
      enrollmentWaitlist: {
        findFirst: vi.fn(async () => null),
      },
    },
    insert: vi.fn(() => ({
      values: vi.fn((val: { userId: string; courseId: string; position: number }) => ({
        returning: vi.fn(async () => {
          if (errRef.current) {
            throw errRef.current;
          }
          await new Promise((r) => setTimeout(r, 5));
          waitlistRows.push(val);
          return [val];
        }),
      })),
    })),
  };

  return {
    rows: waitlistRows,
    locks: lockChains,
    insertErrorRef: errRef,
    mockDb: dbObj,
  };
});

vi.mock("../../../src/config/database.js", () => ({ db: mockDb }));
vi.mock("../../../src/database/schema.js", () => ({
  courses: { __name: "courses", id: "id" },
  enrollments: { __name: "enrollments", userId: "userId", courseId: "courseId" },
  enrollmentWaitlist: {
    __name: "enrollment_waitlist",
    userId: "userId",
    courseId: "courseId",
    position: "position",
  },
  users: { __name: "users" },
}));
vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn(async (key: string, fn: () => Promise<unknown>) => {
    const prev = locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((r) => {
      release = r;
    });
    locks.set(key, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }),
}));
vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn(),
}));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { waitlistService } from "../../../src/modules/courses/waitlist.service.js";
import { ConflictError } from "../../../src/utils/errors.js";

describe("WaitlistService concurrency and unique-violation handling", () => {
  beforeEach(() => {
    rows.length = 0;
    locks.clear();
    insertErrorRef.current = null;
    vi.clearAllMocks();
  });

  it("assigns strictly distinct positions to concurrent joins for the same course", async () => {
    const [resA, resB] = await Promise.all([
      waitlistService.joinWaitlist("user-a", "course-1"),
      waitlistService.joinWaitlist("user-b", "course-1"),
    ]);

    expect([resA.position, resB.position].sort()).toEqual([1, 2]);
  });

  it("maps Postgres 23505 unique violation to ConflictError (409)", async () => {
    insertErrorRef.current = Object.assign(new Error("duplicate key"), {
      cause: { code: "23505" },
    });

    await expect(
      waitlistService.joinWaitlist("user-a", "course-1"),
    ).rejects.toThrow(ConflictError);
  });
});
