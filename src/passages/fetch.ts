import { setTimeout as sleep } from "node:timers/promises";
import { expectedAt, history, isCompletedAcquisition, saveReceipt, sourceUrl, timestampJst } from "./receipts.js";
import type { Receipt, ReceiptStatus, Target } from "./receipts.js";

const MIN_REQUEST_INTERVAL_MS = 1000;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 3;
const MAX_BODY_BYTES = 1024 * 1024;
const USER_AGENT = "TOYAMA-PULSE/1.0 (+https://github.com/nuance-sudo/buri-hackathon)";

interface FetchOptions {
  refresh?: boolean;
  deadlineMs?: number;
  request?: typeof fetch;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

class BodyTooLarge extends Error {}

async function readBody(response: Response): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BODY_BYTES) throw new BodyTooLarge("Response exceeds 1 MiB");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

function retryDelay(raw: string | null, now: number): number {
  if (raw === null) return 0;
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  return Math.max(0, Date.parse(raw) - now) || 0;
}

export async function fetchPassages(root: string, targets: readonly Target[], options: FetchOptions = {}) {
  const { request = fetch, now = Date.now, wait = sleep, refresh = false } = options;
  const timestamp = () => new Date(now()).toISOString();
  const counts: Record<ReceiptStatus | "skipped", number> = {
    available: 0, not_found: 0, missing_metric: 0, http_error: 0, transport_error: 0, invalid_csv: 0, skipped: 0,
  };
  if (targets.some(({ date }) => expectedAt(date) > timestampJst(timestamp()))) {
    throw new Error("Fetch dates must have reached the announced next-day 01:00 JST update");
  }
  let notBefore = 0;
  let stopped: string | undefined;
  let consecutiveFailures = 0;
  for (const target of targets) {
    const last = history(root, target).at(-1);
    if (!refresh && isCompletedAcquisition(last?.status)) {
      counts.skipped++;
      continue;
    }

    let finalReceipt: Receipt | undefined;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      // Leave time to persist the ledger and run inference even when a source is slow.
      const deadline = options.deadlineMs ?? Infinity;
      if (Math.max(now(), notBefore) + REQUEST_TIMEOUT_MS > deadline) {
        stopped = "Daily acquisition budget reached";
        break;
      }
      if (now() < notBefore) await wait(notBefore - now());
      if (now() + REQUEST_TIMEOUT_MS > deadline) {
        stopped = "Daily acquisition budget reached";
        break;
      }
      notBefore = now() + MIN_REQUEST_INTERVAL_MS;
      let response: Response | undefined;
      let bytes: Uint8Array | undefined;
      let failure: unknown;
      try {
        response = await request(sourceUrl(target), {
          headers: { "user-agent": USER_AGENT, accept: "text/csv, */*;q=0.1" },
          redirect: "manual",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (response.status === 200) bytes = await readBody(response);
        else await response.body?.cancel().catch(() => {});
      } catch (error) {
        failure = error;
      }

      const http = response?.status ?? null;
      const status: ReceiptStatus = failure instanceof BodyTooLarge ? "invalid_csv"
        : failure !== undefined ? "transport_error"
        : http === 200 ? "available"
        : http === 404 ? "not_found" : "http_error";
      const message = failure instanceof Error ? failure.message : failure === undefined ? undefined : String(failure);
      finalReceipt = saveReceipt(root, target,
        { http_status: http, status, ...(message ? { error: message } : {}) }, timestamp(), bytes);

      const isRateLimit = http === 429;
      const retry = status === "transport_error" || isRateLimit || (http !== null && http >= 500);
      const rawDelay = response?.headers.get("retry-after") ?? null;
      const requestedDelay = retry ? retryDelay(rawDelay, now()) : 0;
      if (requestedDelay > 60_000 || (isRateLimit && attempt === MAX_RETRIES)) {
        stopped = `Rate limit or extended Retry-After at ${sourceUrl(target)}`;
        break;
      }
      if (http !== null && status === "http_error" && !retry) {
        stopped = `Unexpected HTTP ${http} at ${sourceUrl(target)}`;
        break;
      }
      if (!retry) break;
      notBefore = Math.max(notBefore, now() + Math.max(requestedDelay, 1000 * 2 ** attempt));
    }
    if (!finalReceipt && stopped) break;
    if (!finalReceipt) throw new Error("No acquisition attempt was persisted");
    counts[finalReceipt.status]++;
    const failed = !isCompletedAcquisition(finalReceipt.status);
    consecutiveFailures = failed ? consecutiveFailures + 1 : 0;
    if (consecutiveFailures >= 3 && !stopped) stopped = "Three successive targets could not be fetched or parsed";
    if (stopped) break;
  }
  return { ...counts, stopped };
}
