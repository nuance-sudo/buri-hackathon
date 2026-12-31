import { z } from "zod";
import { selection } from "./contract.js";

export type TestLogLimitReason = "global_daily_limit" | "user_daily_limit";
export const testDurationMs = 60 * 60_000;
export const testLimit = 100;
const index = z.int().min(1).max(testLimit);
const identifier = z.string().regex(/^[a-zA-Z0-9_.:-]{1,128}$/);

// The log is a separate, bounded projection. Never pass an auth, request, error
// or answer object through to storage, including unknown nested properties.
export function redact(value: string) {
  const normalized = value.normalize("NFKC");
  if (/(?:bearer\s+|(?:password|passwd|api[_-]?key|secret|token|パスワード|認証コード|秘密鍵)\s*[:=]|(?:https?:\/\/|www\.)|eyJ[\w-]+\.[\w-]+\.[\w-]+|(?:AKIA|ASIA)[A-Z0-9]{16}|sk-[\w-]{12,})/i.test(normalized)) return "[非表示]";
  const masked = normalized.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\+81|0)\d{1,4}[- ]?\d{1,4}[- ]?\d{4}\b/gi, "[非表示]");
  return masked === normalized ? value : masked;
}
const text = z.string().max(600).transform(redact);
const step = z.strictObject({
  kind: z.enum(["submit", "manual", "choice", "format", "ratio", "error", "cancel", "clear"]),
  before: selection, after: selection, version: identifier.optional(),
  question: text.optional(), answer: text.optional(),
  provider: z.string().max(90).transform(redact).optional(),
  mode: z.enum(["component", "agent"]).optional(),
  operation: identifier.optional(), issue: identifier.optional(),
  comparisonDates: z.array(z.iso.date()).max(31).optional(),
  routes: z.array(z.string().regex(/^[a-zA-Z0-9_.:-]{1,80}$/)).max(20).optional(),
  elapsedMs: z.int().min(0).max(testDurationMs).optional(),
});
const session = { id: z.string().regex(/^[a-f0-9]{12}$/), startedAt: z.int().positive() };
export const testLogRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("start") }),
  z.strictObject({ action: z.literal("append"), ...session, seq: index,
    payload: z.union([step, z.strictObject({ kind: z.literal("mark"), target: index })]) }),
  z.strictObject({ action: z.literal("stop"), ...session }),
]);
export type TestStep = z.input<typeof step>;
export type TestLogRequest = z.input<typeof testLogRequest>;
