import { describe, expect, it, vi } from "vitest";
import { checkPreviewAccess } from "../src/api/preview-auth.js";

const origin = "https://preview.example.test";
const code = "Ab123456".repeat(4);
const authorization = `Bearer ${code}`;

describe("preview access", () => {
  it.each([undefined, "", `${origin}/`, `${origin}.other.test`])(
    "rejects the origin %s without reading the secret",
    async (untrustedOrigin) => {
      const readSecret = vi.fn(async () => code);
      expect(await checkPreviewAccess({ origin: untrustedOrigin, authorization }, origin, readSecret)).toBe(403);
      expect(readSecret).not.toHaveBeenCalled();
    },
  );

  it.each([
    undefined, code, `bearer ${code}`, `Bearer  ${code}`, `${authorization}\n`,
    `Bearer ${code.slice(1)}`, `Bearer ${code.slice(1)}-`, `Bearer ${code.slice(1)}\n`,
  ])(
    "rejects malformed authorization without reading the secret (%s)",
    async (malformedAuthorization) => {
      const readSecret = vi.fn(async () => code);
      expect(await checkPreviewAccess({ origin, authorization: malformedAuthorization }, origin, readSecret)).toBe(401);
      expect(readSecret).not.toHaveBeenCalled();
    },
  );

  it("accepts the matching code and rejects a different well-formed code", async () => {
    expect(await checkPreviewAccess({ origin, authorization }, origin, async () => code)).toBeUndefined();
    expect(await checkPreviewAccess({ origin, authorization }, origin, async () => "0".repeat(32))).toBe(401);
  });

  it("returns unavailable when the secret has the wrong format or cannot be read", async () => {
    const headers = { origin, authorization };
    expect(await checkPreviewAccess(headers, origin, async () => "")).toBe(503);
    expect(await checkPreviewAccess(headers, origin, async () => { throw new Error("read failed"); })).toBe(503);
  });
});
