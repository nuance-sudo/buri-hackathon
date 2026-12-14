import { timingSafeEqual } from "node:crypto";

const bearerPrefix = "Bearer ";

function isPreviewCode(value: string): boolean {
  return value.length === 32 && /^[A-Za-z0-9]{32}$/.test(value);
}

export async function checkPreviewAccess(
  headers: Record<string, string | undefined>,
  allowedOrigin: string,
  readSecret: () => Promise<string>,
): Promise<401 | 403 | 503 | undefined> {
  if (!allowedOrigin || headers.origin !== allowedOrigin) return 403;

  const authorization = headers.authorization;
  if (!authorization?.startsWith(bearerPrefix)) return 401;
  const code = authorization.slice(bearerPrefix.length);
  if (!isPreviewCode(code)) return 401;

  try {
    const secret = await readSecret();
    if (!isPreviewCode(secret)) return 503;
    if (!timingSafeEqual(Buffer.from(code), Buffer.from(secret))) return 401;
  } catch {
    return 503;
  }
}
