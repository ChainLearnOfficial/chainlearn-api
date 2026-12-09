import { describe, expect, it, vi } from "vitest";

vi.mock("../../../src/routes/v1/index.js", () => ({
  registerV1Routes: vi.fn(),
}));

import { cacheControlHeader } from "../../../src/routes/versioning.js";

describe("cacheControlHeader", () => {
  it("marks personalized course listings as private rather than public", () => {
    expect(cacheControlHeader("/api/v1/courses?page=1")).toBe(
      "private, max-age=30",
    );
    expect(cacheControlHeader("/api/v1/courses?page=1", 200, true)).toBe(
      "private, max-age=30",
    );
    expect(cacheControlHeader("/api/v1/courses/")).toBe("private, max-age=30");
  });

  it("marks course detail and sub-routes as private, no-store", () => {
    expect(cacheControlHeader("/api/v1/courses/course-123")).toBe(
      "private, no-store",
    );
    expect(cacheControlHeader("/api/v1/courses/course-123", 200, true)).toBe(
      "private, no-store",
    );
  });

  it("marks user profile data as private", () => {
    expect(cacheControlHeader("/api/v1/users/me")).toBe(
      "private, max-age=60",
    );
  });

  it("marks sensitive namespaces as private, no-store", () => {
    expect(cacheControlHeader("/api/v1/rewards/claim")).toBe("private, no-store");
    expect(cacheControlHeader("/api/v1/quizzes/123")).toBe("private, no-store");
    expect(cacheControlHeader("/api/v1/admin/webhooks")).toBe("private, no-store");
    expect(cacheControlHeader("/api/v1/credentials/abc")).toBe("private, no-store");
  });

  it("defaults other authenticated endpoints to private, no-store instead of null", () => {
    expect(cacheControlHeader("/api/v1/announcements", 200, true)).toBe(
      "private, no-store",
    );
    expect(cacheControlHeader("/api/v1/announcements", 200, false)).toBeNull();
  });

  it("prevents auth responses from being stored", () => {
    expect(cacheControlHeader("/api/v1/auth/challenge")).toBe("no-store");
  });

  it("prevents error responses from being stored", () => {
    expect(cacheControlHeader("/api/v1/users/me", 401)).toBe("no-store");
    expect(cacheControlHeader("/api/v1/courses", 500, true)).toBe("no-store");
  });
});
