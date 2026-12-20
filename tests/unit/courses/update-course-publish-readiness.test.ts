import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../src/config/database.js", () => {
  const mockDb = {
    select: vi.fn(),
    update: vi.fn(),
    query: {
      courses: {
        findFirst: vi.fn(),
      },
    },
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
import { courseService } from "../../../src/modules/courses/course.service.js";
import { ValidationError } from "../../../src/utils/errors.js";

const mockDb = vi.mocked(db);

function selectWhereChain(result: unknown[]) {
  const chain: Record<string, unknown> = {};
  chain.from = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockResolvedValue(result);
  return chain;
}

function selectGroupByChain(result: unknown[]) {
  const chain: Record<string, unknown> = {};
  chain.from = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockReturnValue(chain);
  chain.groupBy = vi.fn().mockResolvedValue(result);
  return chain;
}

describe("CourseService.updateCourse publish-readiness gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const draftCourse = {
    id: "course-1",
    title: "Draft Course",
    description: "A course description",
    difficulty: "beginner",
    contentHash: null,
    tags: [],
    courseModules: null,
    modules: [],
    isActive: false,
    isDraft: true,
    archivedAt: null,
    prerequisites: [],
    accessibilityScore: 100,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  };

  it("rejects isActive: true when the course fails publish readiness (0 modules)", async () => {
    mockDb.select.mockReturnValueOnce(selectWhereChain([draftCourse]) as never);
    mockDb.query.courses.findFirst.mockResolvedValueOnce(draftCourse as never);

    await expect(
      courseService.updateCourse("course-1", { isActive: true }),
    ).rejects.toThrow(ValidationError);

    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("allows isActive: true when the course passes publish readiness", async () => {
    const readyCourse = {
      ...draftCourse,
      modules: [
        {
          id: "mod-1",
          title: "Module 1",
          description: "Module description",
          order: 0,
        },
      ],
    };
    const updatedRow = { ...readyCourse, isActive: true, isDraft: false };

    mockDb.select
      .mockReturnValueOnce(selectWhereChain([readyCourse]) as never)
      .mockReturnValueOnce(
        selectGroupByChain([{ moduleId: "mod-1", questionCount: 3 }]) as never,
      );
    mockDb.query.courses.findFirst.mockResolvedValueOnce(readyCourse as never);
    mockDb.update.mockReturnValueOnce({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue([updatedRow]),
        }),
      }),
    } as never);

    const result = await courseService.updateCourse("course-1", {
      isActive: true,
    });

    expect(result.isActive).toBe(true);
    expect(result.isDraft).toBe(false);
    expect(mockDb.update).toHaveBeenCalledTimes(1);
  });

  it("allows updating unrelated fields without touching isActive even when not ready", async () => {
    const updatedRow = { ...draftCourse, title: "Updated Draft Title" };

    mockDb.select.mockReturnValueOnce(selectWhereChain([draftCourse]) as never);
    mockDb.update.mockReturnValueOnce({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue([updatedRow]),
        }),
      }),
    } as never);

    const result = await courseService.updateCourse("course-1", {
      title: "Updated Draft Title",
    });

    expect(result.title).toBe("Updated Draft Title");
    expect(result.isActive).toBe(false);
    expect(mockDb.query.courses.findFirst).not.toHaveBeenCalled();
  });
});
