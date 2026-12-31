import { describe, expect, it } from "vitest";
import { edgeOriginAllowed } from "../apps/web/src/api/edge-origin.js";

const edge = "https://d111abcdef8.cloudfront.net";
const ok = { publicSite: true, apiOrigin: edge, conversationOrigin: edge };

describe("edgeOriginAllowed", () => {
  it("allows the same strict CloudFront origin on the public site", () => {
    expect(edgeOriginAllowed(edge, ok)).toBe(true);
  });

  it("rejects non-public builds", () => {
    expect(edgeOriginAllowed(edge, { ...ok, publicSite: false })).toBe(false);
    expect(edgeOriginAllowed(edge, { ...ok, publicSite: undefined })).toBe(false);
  });

  it("rejects when API and conversation origins differ", () => {
    expect(edgeOriginAllowed(edge, { ...ok, conversationOrigin: "https://d222.cloudfront.net" })).toBe(false);
    expect(edgeOriginAllowed(edge, { ...ok, apiOrigin: "https://d222.cloudfront.net" })).toBe(false);
    expect(edgeOriginAllowed(edge, { ...ok, apiOrigin: undefined })).toBe(false);
  });

  it.each([
    "http://d111.cloudfront.net",
    "https://D111.cloudfront.net",
    "https://111.cloudfront.net",
    "https://d111.cloudfront.net/",
    "https://d111.cloudfront.net:443",
    "https://d111.cloudfront.net.evil.com",
    "https://evil.com#.d111.cloudfront.net",
    "https://x.d111.cloudfront.net",
    "https://d111-a.cloudfront.net",
    "https://d.cloudfront.net/path",
    "https://user@d111.cloudfront.net",
    " https://d111.cloudfront.net",
    "",
  ])("rejects %j", origin => {
    expect(edgeOriginAllowed(origin, { publicSite: true, apiOrigin: origin, conversationOrigin: origin })).toBe(false);
  });

  it("rejects a non-string origin", () => {
    expect(edgeOriginAllowed(undefined, { publicSite: true })).toBe(false);
  });
});
