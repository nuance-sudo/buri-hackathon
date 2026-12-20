import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { gzipSync } from "node:zlib";
import { SdkS3ObjectStore } from "../adapters/s3-snapshot.js";
import { SnapshotIntegrityError } from "../adapters/snapshot-errors.js";
import { EVENT_END_MS, EVENT_START_MS, isEventOpen } from "./event-access.js";
import { ApiError } from "./errors.js";
import type { HttpApiEvent } from "./lambda.js";
import { createLambdaHandler, previewDenied } from "./lambda.js";
import { openToyamaArchive } from "./toyama-archive.js";

const version = process.env.SNAPSHOT_VERSION;
async function load(daily?: { bytes: Uint8Array; sha: string }) {
  const sha = process.env.TOYAMA_SHA256;
  const bucket = process.env.SNAPSHOT_BUCKET;
  if (!bucket || !sha || !/^[a-f0-9]{64}$/.test(sha) || version !== "toyama-" + sha.slice(0, 16)) {
    throw new SnapshotIntegrityError("Invalid preview configuration");
  }
  const store = new SdkS3ObjectStore(bucket);
  const preview = daily ? await openToyamaArchive(daily.bytes, daily.sha)
    : await openToyamaArchive(await store.getObject(`snapshots/${version}/preview.zip`), sha);
  const { repository } = preview;
  const counts = repository.getPedestrianCounts.bind(repository);
  const weather = repository.getWeatherHourly.bind(repository);
  // Bound the row count before DuckDB materializes results for a synchronous Lambda response.
  repository.getPedestrianCounts = (filter = {}) => {
    if (!(filter.locationId && filter.hourJst !== undefined)) limitDays(filter, filter.locationId ? 180 : 7);
    return counts(filter);
  };
  repository.getWeatherHourly = (filter = {}) => {
    limitDays(filter, 90);
    return weather(filter);
  };
  return { version: daily ? "toyama-" + daily.sha.slice(0, 16) : version,
    repository, forecast: preview.forecast, close: preview.close };
}

function limitDays({ dateFrom, dateTo }: { dateFrom?: string; dateTo?: string }, limit: number) {
  if (!dateFrom || !dateTo || Date.parse(dateTo) - Date.parse(dateFrom) >= limit * 86_400_000) {
    throw new ApiError("INVALID_QUERY_PARAMETER", `Specify dateFrom and dateTo covering at most ${limit} days.`);
  }
}

const s3 = new S3Client({});
let cached: Awaited<ReturnType<typeof load>> | undefined;
let etag: string | undefined;
let nextCheck = 0;

// Lambda processes one invocation at a time per environment. Pin both
// repository and forecast to that invocation, including at a version change.
async function getRepository() {
  const key = process.env.DAILY_KEY;
  if (key && Date.now() >= nextCheck) {
    nextCheck = Date.now() + 60_000;
    try {
      const result = await s3.send(new GetObjectCommand({
        Bucket: process.env.SNAPSHOT_BUCKET, Key: key, IfNoneMatch: etag,
      }));
      const sha = result.Metadata?.sha256;
      if (!result.Body || !sha || !/^[a-f0-9]{64}$/.test(sha)) throw new Error("Invalid daily archive");
      const next = await load({ bytes: await result.Body.transformToByteArray(), sha });
      const old = cached;
      cached = next;
      etag = result.ETag;
      await old?.close();
    } catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode !== 304) {
        console.error({ message: "Daily archive unavailable", name: error instanceof Error ? error.name : "Unknown" });
      }
    }
  }
  return cached ??= await load();
}

const analytics = createLambdaHandler({
  sourceMode: "s3", provider: { getRepository },
  getForecast: async () => cached!.forecast,
  allowedOrigin: process.env.ALLOWED_ORIGIN,
  logError: (error, requestId) => console.error({ requestId, name: error instanceof Error ? error.name : "Unknown" }),
});

export async function handler(event: HttpApiEvent) {
  const path = event.rawPath ?? event.requestContext.http.path;
  if (path.startsWith("/event/")) {
    const now = Date.now();
    const headers = { "cache-control": "no-store", "content-type": "application/json" };
    if (process.env.PUBLIC_EVENT !== "burikaigi2027" || event.requestContext.http.method !== "GET" ||
        !process.env.ALLOWED_ORIGIN || event.headers?.origin !== process.env.ALLOWED_ORIGIN) {
      return { statusCode: 403, headers, body: "{}" };
    }
    if (path === "/event/status") {
      return { statusCode: 200, headers, body: JSON.stringify({
        open: isEventOpen(now), nextChangeMs: Math.max(0, (now < EVENT_START_MS ? EVENT_START_MS : EVENT_END_MS) - now),
      }) };
    }
    if (!isEventOpen(now)) return { statusCode: 401, headers, body: "{}" };
    // API Gateway exposes only the explicit map routes under this prefix.
    event = { ...event, rawPath: path.slice("/event".length) };
  } else {
    const denied = previewDenied(event);
    if (denied) return denied;
  }
  const result = await analytics(event);
  const encodings = event.headers?.["accept-encoding"]?.split(",").map(value => value.trim());
  if (result.body.length > 1024 && encodings?.includes("gzip")) {
    return { ...result, isBase64Encoded: true, body: gzipSync(result.body).toString("base64"),
      headers: { ...result.headers, "content-encoding": "gzip", vary: "Accept-Encoding" } };
  }
  return result;
}
