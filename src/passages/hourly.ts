import { csvRows } from "../adapters/normalization.js";
import { timestampJst } from "./receipts.js";
import type { Camera } from "./receipts.js";

export interface HourlyRow {
  location_id: string;
  observed_at_jst: string;
  fetched_at_jst: string;
  passing_count: number | null;
}

const HEADER = ["location_id", "observed_at_jst", "fetched_at_jst", "passing_count"];
const HOUR_MS = 3_600_000;

/** Select the latest eligible record for each hour of the cutoff's JST date. */
export function hourlyRows(path: string, cameras: readonly Camera[], asOf: string): HourlyRow[] {
  const cutoff = timestampJst(asOf);
  const today = cutoff.slice(0, 10);
  const knownLocations = new Set(cameras.map(({ location_id }) => location_id));
  const [header, ...body] = csvRows(path, "utf8");
  if (header?.length !== HEADER.length || HEADER.some((column, index) => header[index] !== column)) {
    throw new Error(`Expected hourly CSV columns ${HEADER.join(",")} in ${path}`);
  }

  const versions = new Map<string, number | null>();
  const latest = new Map<string, HourlyRow>();
  for (const [index, cells] of body.entries()) {
    if (cells.length === 0) continue;
    const rowLabel = `hourly CSV row ${index + 2} in ${path}`;
    if (cells.length !== HEADER.length) throw new Error(`Invalid field count at ${rowLabel}`);
    const [location, observed, fetched, count] = cells;
    if (!knownLocations.has(location)) throw new Error(`Unknown location ${location} at ${rowLabel}`);

    const observedAt = timestampJst(observed);
    const fetchedAt = timestampJst(fetched);
    if (observedAt.slice(13, 26) !== ":00:00.000000") {
      throw new Error(`Expected a JST hour start at ${rowLabel}`);
    }
    const hourEnd = timestampJst(new Date(Date.parse(observedAt) + HOUR_MS).toISOString());
    if (fetchedAt < hourEnd) throw new Error(`Observation fetched before the hour ended at ${rowLabel}`);

    const passingCount = count === "" ? null : Number(count);
    if (passingCount !== null && (!/^\d+$/.test(count) || !Number.isSafeInteger(passingCount))) {
      throw new Error(`Invalid passing_count at ${rowLabel}`);
    }
    if (fetchedAt > cutoff || observedAt.slice(0, 10) !== today) continue;

    const slot = `${location}|${observedAt}`;
    const version = `${slot}|${fetchedAt}`;
    const previousCount = versions.get(version);
    if (previousCount !== undefined && previousCount !== passingCount) {
      throw new Error(`Conflicting counts for the same location, hour and fetch time at ${rowLabel}`);
    }
    versions.set(version, passingCount);

    const current = latest.get(slot);
    if (!current || current.fetched_at_jst < fetchedAt) {
      latest.set(slot, {
        location_id: location, observed_at_jst: observedAt, fetched_at_jst: fetchedAt, passing_count: passingCount,
      });
    }
  }

  return [...latest.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([, row]) => row);
}
