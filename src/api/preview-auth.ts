const previewReadScope = "toyama-preview/read";

export interface PreviewJwt {
  claims?: Record<string, unknown>;
  scopes?: readonly string[];
}

export function checkPreviewAccess(
  origin: string | undefined,
  jwt: PreviewJwt | undefined,
  allowedOrigin: string | undefined,
  clientId: string | undefined,
): 401 | 403 | undefined {
  if (!allowedOrigin || origin !== allowedOrigin) return 403;

  // API Gateway validates the signature, issuer, audience, and expiry.
  const claims = jwt?.claims;
  if (
    !clientId ||
    claims?.token_use !== "access" ||
    claims.client_id !== clientId ||
    !Array.isArray(jwt?.scopes) ||
    !jwt.scopes.includes(previewReadScope)
  ) return 401;
}
