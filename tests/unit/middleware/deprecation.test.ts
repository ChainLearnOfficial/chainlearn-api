import { describe, it, expect, vi } from "vitest";
import type { FastifyRequest, FastifyReply } from "fastify";
import { deprecationHeader } from "../../../src/middleware/deprecation.js";

function buildReply() {
  const headers: Record<string, string> = {};
  const reply = {
    header: vi.fn((name: string, value: string) => {
      headers[name] = value;
      return reply;
    }),
  };
  return { reply, headers };
}

describe("deprecationHeader (RFC 9745 / #875)", () => {
  it("emits RFC 9745 @<unixtime> Deprecation header instead of boolean true", async () => {
    const { reply, headers } = buildReply();
    const deprecatedAt = "2026-01-01T00:00:00Z";
    const expectedUnix = Math.floor(new Date(deprecatedAt).getTime() / 1000);
    const handler = deprecationHeader("v1", "2026-12-31T00:00:00Z", deprecatedAt);

    await handler({} as FastifyRequest, reply as unknown as FastifyReply);

    expect(headers["Deprecation"]).toBe(`@${expectedUnix}`);
    expect(headers["Deprecation"]).toMatch(/^@\d+$/);
  });

  it("defaults Deprecation timestamp to current unix time when deprecatedAt is omitted", async () => {
    const { reply, headers } = buildReply();
    const before = Math.floor(Date.now() / 1000);
    const handler = deprecationHeader("1", "2026-12-31T00:00:00Z");
    const after = Math.floor(Date.now() / 1000);

    await handler({} as FastifyRequest, reply as unknown as FastifyReply);

    expect(headers["Deprecation"]).toMatch(/^@\d+$/);
    const emitted = Number.parseInt(headers["Deprecation"].slice(1), 10);
    expect(emitted).toBeGreaterThanOrEqual(before);
    expect(emitted).toBeLessThanOrEqual(after);
  });

  it("sets the Sunset header as a valid HTTP-date (RFC 8594)", async () => {
    const { reply, headers } = buildReply();
    const handler = deprecationHeader("v1", "2026-12-31T00:00:00Z");

    await handler({} as FastifyRequest, reply as unknown as FastifyReply);

    expect(headers["Sunset"]).toBe(new Date("2026-12-31T00:00:00Z").toUTCString());
    expect(headers["Sunset"]).toMatch(
      /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/,
    );
  });

  it("computes successor-version Link correctly for both 'v1' and '1' inputs", async () => {
    for (const version of ["v1", "1", "V1"]) {
      const { reply, headers } = buildReply();
      const handler = deprecationHeader(version, "2026-12-31T00:00:00Z");
      await handler({} as FastifyRequest, reply as unknown as FastifyReply);
      expect(headers["Link"]).toBe('</api/v2>; rel="successor-version"');
    }
  });

  it("computes successor-version for multi-digit versions", async () => {
    const { reply, headers } = buildReply();
    const handler = deprecationHeader("v9", "2026-12-31T00:00:00Z");

    await handler({} as FastifyRequest, reply as unknown as FastifyReply);

    expect(headers["Link"]).toBe('</api/v10>; rel="successor-version"');
  });

  it("throws on invalid version strings instead of emitting NaN", () => {
    expect(() => deprecationHeader("invalid", "2026-12-31T00:00:00Z")).toThrow(
      /Invalid API version/,
    );
    expect(() => deprecationHeader("v0", "2026-12-31T00:00:00Z")).toThrow(
      /Invalid API version/,
    );
    expect(() => deprecationHeader("", "2026-12-31T00:00:00Z")).toThrow(
      /Invalid API version/,
    );
  });

  it("throws on unparseable sunsetDate or deprecatedAt instead of emitting Invalid Date", () => {
    expect(() => deprecationHeader("v1", "not-a-date")).toThrow(/Invalid sunsetDate/);
    expect(() =>
      deprecationHeader("v1", "2026-12-31T00:00:00Z", "not-a-date"),
    ).toThrow(/Invalid deprecatedAt/);
  });

  it("sets all three headers on every call", async () => {
    const { reply, headers } = buildReply();
    const handler = deprecationHeader("v1", "2026-06-01T00:00:00Z", "2026-01-01T00:00:00Z");

    await handler(
      { method: "POST", url: "/api/v1/anything" } as unknown as FastifyRequest,
      reply as unknown as FastifyReply,
    );

    expect(Object.keys(headers).sort()).toEqual(["Deprecation", "Link", "Sunset"]);
  });
});
