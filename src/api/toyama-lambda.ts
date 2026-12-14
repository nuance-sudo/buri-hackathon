import { gzipSync } from "node:zlib";
import { SdkS3ObjectStore } from "../adapters/s3-snapshot.js";
import { SnapshotIntegrityError } from "../adapters/snapshot-errors.js";
import { ApiError } from "./errors.js";
import type { HttpApiEvent } from "./lambda.js";
import { createLambdaHandler, previewDenied } from "./lambda.js";
import { openToyamaArchive } from "./toyama-archive.js";

const version = process.env.SNAPSHOT_VERSION;
async function load() {
  const sha = process.env.TOYAMA_SHA256;
  const bucket = process.env.SNAPSHOT_BUCKET;
  if (!bucket || !sha || !/^[a-f0-9]{64}$/.test(sha) || version !== "toyama-" + sha.slice(0, 16)) {
    throw new SnapshotIntegrityError("Invalid preview configuration");
  }
  const store = new SdkS3ObjectStore(bucket);
  const preview = await openToyamaArchive(await store.getObject(`snapshots/${version}/preview.zip`), sha);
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
  return { version, repository, forecast: preview.forecast };
}

function limitDays({ dateFrom, dateTo }: { dateFrom?: string; dateTo?: string }, limit: number) {
  if (!dateFrom || !dateTo || Date.parse(dateTo) - Date.parse(dateFrom) >= limit * 86_400_000) {
    throw new ApiError("INVALID_QUERY_PARAMETER", `Specify dateFrom and dateTo covering at most ${limit} days.`);
  }
}

let pending: ReturnType<typeof load> | undefined;
function getRepository() {
  return pending ??= load().catch(error => { pending = undefined; throw error; });
}

const analytics = createLambdaHandler({
  sourceMode: "s3", provider: { getRepository },
  getForecast: async () => (await getRepository()).forecast,
  allowedOrigin: process.env.ALLOWED_ORIGIN,
  logError: (error, requestId) => console.error({ requestId, name: error instanceof Error ? error.name : "Unknown" }),
});

export async function handler(event: HttpApiEvent) {
  const denied = previewDenied(event);
  if (denied) return denied;
  const result = await analytics(event);
  const encodings = event.headers?.["accept-encoding"]?.split(",").map(value => value.trim());
  if (result.body.length > 1024 && encodings?.includes("gzip")) {
    return { ...result, isBase64Encoded: true, body: gzipSync(result.body).toString("base64"),
      headers: { ...result.headers, "content-encoding": "gzip", vary: "Accept-Encoding" } };
  }
  return result;
}
