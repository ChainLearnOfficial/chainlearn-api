import { describe, it, expect, vi } from "vitest";

vi.mock("../../../src/modules/courses/course.service.js", () => ({
  courseService: {
    listCourses: vi.fn(),
  },
}));

vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

import {
  COURSE_LISTING_CACHE_TTL_SECONDS,
  COURSE_CACHE_WARM_INTERVAL_MS,
} from "../../../src/cache/warmer.js";

describe("course listing cache warmer interval and TTL", () => {
  it("keeps the warm interval strictly shorter than the listing cache TTL", () => {
    const ttlMs = COURSE_LISTING_CACHE_TTL_SECONDS * 1000;

    expect(COURSE_LISTING_CACHE_TTL_SECONDS).toBeGreaterThan(0);
    expect(COURSE_CACHE_WARM_INTERVAL_MS).toBeGreaterThan(0);
    expect(COURSE_CACHE_WARM_INTERVAL_MS).toBeLessThan(ttlMs);
  });
});
