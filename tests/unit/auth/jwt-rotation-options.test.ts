import { describe, it, expect, vi } from "vitest";
import { wrapJwtVerifyWithRotation } from "../../../src/server.js";

describe("wrapJwtVerifyWithRotation", () => {
  it("preserves caller verify options such as ignoreExpiration and algorithms on fallback secrets", () => {
    const originalVerify = vi.fn((_token: string, options?: Record<string, unknown>) => {
      if (options?.secret === "old-secret") {
        return { sub: "user-1", optionsUsed: options };
      }
      throw new Error("invalid signature");
    });

    const verify = wrapJwtVerifyWithRotation(originalVerify as any, ["old-secret"]);

    const result = verify("jwt-token", {
      ignoreExpiration: true,
      algorithms: ["HS256"],
    }) as unknown as { sub: string; optionsUsed: Record<string, unknown> };

    expect(result.sub).toBe("user-1");
    expect(originalVerify).toHaveBeenNthCalledWith(1, "jwt-token", {
      ignoreExpiration: true,
      algorithms: ["HS256"],
    });
    expect(originalVerify).toHaveBeenNthCalledWith(2, "jwt-token", {
      ignoreExpiration: true,
      algorithms: ["HS256"],
      secret: "old-secret",
    });
  });
});
