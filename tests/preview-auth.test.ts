import { afterEach, describe, expect, it, vi } from "vitest";
import { handler } from "../src/api/lambda.js";
import { checkPreviewAccess } from "../src/api/preview-auth.js";
import type { PreviewJwt } from "../src/api/preview-auth.js";

const origin = "https://preview.example.test";
const clientId = "preview-app";
const jwt: PreviewJwt = { claims: { token_use: "access", client_id: clientId }, scopes: ["openid", "toyama-preview/read"] };

afterEach(() => vi.unstubAllEnvs());

describe("preview access", () => {
  it("accepts the expected client's access token with the read scope", () => {
    expect(checkPreviewAccess(origin, jwt, origin, clientId)).toBeUndefined();
  });

  it.each([undefined, "", `${origin}/`, `${origin}.other.test`])(
    "rejects an unlisted origin (%s) even with a valid token",
    (untrustedOrigin) => {
      expect(checkPreviewAccess(untrustedOrigin, jwt, origin, clientId)).toBe(403);
    },
  );

  it("denies all origins when the allowed origin is missing", () => {
    expect(checkPreviewAccess(origin, jwt, undefined, clientId)).toBe(403);
  });

  const denied: [string, PreviewJwt | undefined][] = [
    ["no authorizer JWT", undefined],
    ["missing claims", { scopes: jwt.scopes }],
    ["an ID token", { ...jwt, claims: { ...jwt.claims, token_use: "id" } }],
    ["another client", { ...jwt, claims: { ...jwt.claims, client_id: "other" } }],
    ["a missing scope", { ...jwt, scopes: undefined }],
    ["an unrelated scope", { ...jwt, scopes: ["openid", "toyama-preview/read-all"] }],
  ];
  it.each(denied)("rejects %s", (_, untrustedJwt) => {
    expect(checkPreviewAccess(origin, untrustedJwt, origin, clientId)).toBe(401);
  });

  it("denies a valid token when the configured client ID is missing", () => {
    expect(checkPreviewAccess(origin, jwt, origin, undefined)).toBe(401);
  });

  it.each([
    ["synthetic-v1", undefined],
    [undefined, clientId],
    ["", undefined],
    [undefined, ""],
  ])("rejects requests without authorizer context when preview configuration is present (%s / %s)", async (version, app) => {
    vi.stubEnv("SNAPSHOT_VERSION", version);
    vi.stubEnv("PREVIEW_CLIENT_ID", app);
    vi.stubEnv("ALLOWED_ORIGIN", origin);
    const response = await handler({
      headers: { origin, authorization: "Bearer unverified" },
      requestContext: { http: { method: "GET", path: "/health" } },
    });
    expect(response.statusCode).toBe(401);
  });
});
