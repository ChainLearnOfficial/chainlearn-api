import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../src/config/database.js", () => {
  const mockDb = {
    select: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    transaction: vi.fn(),
  };
  return { db: mockDb };
});

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../../src/utils/lock.js", () => ({
  withLock: vi.fn(async (_key: string, fn: () => Promise<unknown>) => fn()),
}));

vi.mock("../../../src/audit/index.js", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/cache/index.js", () => ({
  cacheGet: vi.fn().mockResolvedValue(null),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheDel: vi.fn().mockResolvedValue(undefined),
  cacheInvalidatePattern: vi.fn().mockResolvedValue(undefined),
  cacheKey: (...parts: (string | number)[]) => parts.join(":"),
  cacheKeyPattern: (...parts: (string | number)[]) => `${parts.join(":")}:*`,
}));

vi.mock("../../../src/config/index.js", () => ({
  config: { MAX_ENROLLMENTS: 10 },
}));

import { db } from "../../../src/config/database.js";
import { cacheDel, cacheInvalidatePattern } from "../../../src/cache/index.js";
import { courseService } from "../../../src/modules/courses/course.service.js";

const mockDb = vi.mocked(db);
const mockCacheDel = vi.mocked(cacheDel);
const mockCacheInvalidatePattern = vi.mocked(cacheInvalidatePattern);

function selectWhereChain(result: unknown[]) {
  const chain: Record<string, unknown> = {};
  chain.from = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockResolvedValue(result);
  return chain;
}

describe("CourseService module edits cache invalidation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const baseCourse = {
    id: "course-1",
    description: "Course description",
    courseModules: null,
    modules: [{ id: "m1", title: "Intro", description: "Old desc", order: 0 }],
  };

  it("invalidates syllabus and user:modules caches on createModule", async () => {
    mockDb.select.mockReturnValueOnce(selectWhereChain([baseCourse]) as never);
    mockDb.update.mockReturnValueOnce({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue(undefined),
      }),
    } as never);

    await courseService.createModule("course-1", {
      title: "New Module",
      description: "New desc",
    });

    expect(mockCacheDel).toHaveBeenCalledWith("courses:syllabus:course-1");
    expect(mockCacheDel).toHaveBeenCalledWith("courses:detail:course-1");
    expect(mockCacheInvalidatePattern).toHaveBeenCalledWith("user:modules:*");
    expect(mockCacheInvalidatePattern).toHaveBeenCalledWith("courses:list:*");
  });

  it("invalidates syllabus and user:modules caches on updateModule", async () => {
    mockDb.select.mockReturnValueOnce(selectWhereChain([baseCourse]) as never);
    mockDb.update.mockReturnValueOnce({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue(undefined),
      }),
    } as never);

    await courseService.updateModule("course-1", "m1", {
      title: "Renamed Intro",
    });

    expect(mockCacheDel).toHaveBeenCalledWith("courses:syllabus:course-1");
    expect(mockCacheInvalidatePattern).toHaveBeenCalledWith("user:modules:*");
  });

  it("invalidates syllabus and user:modules caches on deleteModule", async () => {
    mockDb.select.mockReturnValueOnce(selectWhereChain([baseCourse]) as never);
    mockDb.transaction.mockImplementationOnce(async (cb) => {
      const tx = {
        delete: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue(undefined),
        }),
        update: vi.fn().mockReturnValue({
          set: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValue(undefined),
          }),
        }),
      };
      return cb(tx as never);
    });

    await courseService.deleteModule("course-1", "m1");

    expect(mockCacheDel).toHaveBeenCalledWith("courses:syllabus:course-1");
    expect(mockCacheInvalidatePattern).toHaveBeenCalledWith("user:modules:*");
  });
});
