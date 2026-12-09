import type { FastifyRequest, FastifyReply } from "fastify";

const VERSION_PATTERN = /^[vV]?([1-9]\d*)$/;

function parseVersionNumber(version: string): number {
  const match = VERSION_PATTERN.exec(version.trim());
  if (!match) {
    throw new Error(`Invalid API version: "${version}"`);
  }
  return Number.parseInt(match[1], 10);
}

function parseDateInput(value: string | number | Date, label: string): Date {
  const date =
    value instanceof Date
      ? new Date(value.getTime())
      : typeof value === "number"
        ? new Date(value < 1e12 ? value * 1000 : value)
        : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid ${label}: "${String(value)}"`);
  }
  return date;
}

export function deprecationHeader(
  version: string,
  sunsetDate: string,
  deprecatedAt?: string | number | Date,
) {
  const majorVersion = parseVersionNumber(version);
  const parsedSunset = parseDateInput(sunsetDate, "sunsetDate");
  const parsedDeprecatedAt =
    deprecatedAt !== undefined
      ? parseDateInput(deprecatedAt, "deprecatedAt")
      : new Date();
  const deprecationUnix = Math.floor(parsedDeprecatedAt.getTime() / 1000);
  const sunsetHttpDate = parsedSunset.toUTCString();
  const successorLink = `</api/v${majorVersion + 1}>; rel="successor-version"`;

  return async (_request: FastifyRequest, reply: FastifyReply) => {
    reply.header("Deprecation", `@${deprecationUnix}`);
    reply.header("Sunset", sunsetHttpDate);
    reply.header("Link", successorLink);
  };
}
