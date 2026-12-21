import { SdkS3ObjectStore } from "../adapters/s3-snapshot.js";
import { SnapshotIntegrityError } from "../adapters/snapshot-errors.js";
import { ApiError } from "./errors.js";
import { openToyamaArchive } from "./toyama-archive.js";

const version = process.env.SNAPSHOT_VERSION;
export async function loadArchive(daily?: { bytes: Uint8Array; sha: string }) {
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
