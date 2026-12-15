import { S3Client } from "@aws-sdk/client-s3";
import { rangeTargets, timestampJst } from "../passages/receipts.js";
import type { Camera } from "../passages/receipts.js";
import { collectDay } from "./collect.js";
import { AnalyticsStore } from "./store.js";

export function acquisitionDate(scheduledAt: string) {
  // Scheduler retries retain their original observation date across midnight.
  const instant = timestampJst(scheduledAt);
  return timestampJst(new Date(Date.parse(instant) - 86_400_000).toISOString()).slice(0, 10);
}

export async function handler(event: { scheduledAt: string; refresh?: boolean; retryLate?: boolean },
                              context: { getRemainingTimeInMillis(): number }) {
  const { ANALYTICS_BUCKET, CAMERAS } = process.env;
  if (!ANALYTICS_BUCKET || !CAMERAS) throw new Error("Missing collector configuration");
  const cameras = JSON.parse(CAMERAS) as Camera[];
  const store = new AnalyticsStore(ANALYTICS_BUCKET, new S3Client({}));
  const deadlineMs = Date.now() + context.getRemainingTimeInMillis() - 60_000;
  const yesterday = acquisitionDate(event.scheduledAt);
  const days = [yesterday];
  if (event.retryLate) {
    const previous = acquisitionDate(yesterday + "T00:00:00+09:00");
    days.push(previous, acquisitionDate(previous + "T00:00:00+09:00"));
  }
  for (const date of days) {
    const result = await collectDay(store, rangeTargets({ from: date, to: date }, cameras), {
      refresh: event.refresh === true, retryMissingOnly: date !== yesterday, deadlineMs,
    });
    console.log({ date, ...result });
    if (result.stopped || result.invalid_csv || result.transport_error || result.http_error) {
      throw new Error(`Incomplete collection for ${date}, inspect receipts before resuming`);
    }
  }
}
