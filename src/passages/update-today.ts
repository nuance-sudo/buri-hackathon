import { randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hourStart } from "../contracts/constants.js";
import { PedestrianQualityFlag } from "../contracts/enums.js";
import { fetchPassages } from "./fetch.js";
import { hourlyRows } from "./hourly.js";
import type { HourlyRow } from "./hourly.js";
import { ATTRIBUTION, SOURCE_PAGE, digest, expectedAt, history, normalize, rangeTargets, selectVersion, timestampJst } from "./receipts.js";
import type { Camera } from "./receipts.js";

const HOURS = 24;
const WINDOW = 28 * HOURS;
const DAY = 86_400_000;
const RETRY_MS = 60 * 60_000;
const shift = (day: string, n: number) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);
type Counts = Record<string, (number | null)[]>;
export type Predict = (input: { contexts: Counts; horizon: number }) =>
  { predictions: Counts; metadata: Record<string, unknown> };

interface Options {
  root: string;
  cameras: readonly Camera[];
  predict: Predict;
  now?: () => number;
  hourlyDir?: string;
  offline?: boolean;
  request?: typeof fetch;
  onWarning?: (message: string, stop: boolean) => void;
}

interface Version {
  input_id: string;
  cutoff_jst: string;
  issued_at_jst: string;
  hourly: HourlyRow[];
}

// A missed delivery or a partial file must not erase measurements used in an earlier issue.
function mergeHourly(previous: HourlyRow[], incoming: HourlyRow[]) {
  const rows = new Map<string, HourlyRow>();
  for (const row of [...previous, ...incoming]) {
    const key = row.location_id + row.observed_at_jst;
    const prior = rows.get(key);
    if (!prior || prior.fetched_at_jst < row.fetched_at_jst) rows.set(key, row);
    else if (prior.fetched_at_jst === row.fetched_at_jst && prior.passing_count !== row.passing_count) {
      throw new Error("Conflicting hourly measurements for " + key);
    }
  }
  return [...rows.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, row]) => row);
}

function publish(directory: string, id: string, version: Version) {
  mkdirSync(directory, { recursive: true });
  const temporary = join(directory, "." + randomUUID());
  try {
    writeFileSync(temporary, JSON.stringify(version, null, 2) + "\n", { flag: "wx" });
    linkSync(temporary, join(directory, id + ".json"));
    renameSync(temporary, join(directory, "latest.json"));
  } finally {
    rmSync(temporary, { force: true });
  }
}

export async function updateToday(options: Options) {
  const { root, cameras, predict, hourlyDir, now = Date.now } = options;
  const clock = () => timestampJst(new Date(now()).toISOString());
  const start = clock();
  const day = start.slice(0, 10);
  const yesterday = shift(day, -1);
  const directory = join(root, "intraday", day);
  const latest = join(directory, "latest.json");
  const previous: Version | undefined = existsSync(latest) ? JSON.parse(readFileSync(latest, "utf8")) : undefined;
  if (previous && previous.issued_at_jst > start) throw new Error("Clock precedes last issue");
  if (Number(start.slice(11, 13)) === 23) return { status: "day_finished", day };

  // The public daily export is not a live feed. Retry only the unavailable camera-days.
  const targets = rangeTargets({ from: shift(day, -WINDOW / HOURS), to: yesterday }, cameras);
  if (!options.offline && start >= expectedAt(yesterday)) {
    const due = targets.filter(target => {
      if (target.date !== yesterday) return false;
      const { selected, latest } = selectVersion(history(root, target), start);
      return selected?.status !== "available" && (!latest || Date.parse(start) - Date.parse(latest.fetched_at_jst) >= RETRY_MS);
    });
    if (due.length) {
      const result = await fetchPassages(root, due, { refresh: true, now, request: options.request });
      if (result.stopped || result.http_error || result.transport_error || result.invalid_csv) {
        const stop = result.stopped?.startsWith("Rate limit") ?? false;
        options.onWarning?.("Daily acquisition incomplete: " + JSON.stringify(result) +
          (stop ? " Further network requests disabled for this process." : ""), stop);
      }
    }
  }

  const readAt = clock();
  if (!readAt.startsWith(day)) return { status: "day_finished", day };
  const file = hourlyDir && join(hourlyDir, day + ".csv");
  const hourly = mergeHourly(previous?.hourly ?? [], file && existsSync(file) ? hourlyRows(file, cameras, readAt) : []);
  const cutoff = clock();
  if (!cutoff.startsWith(day)) return { status: "day_finished", day };
  const valid = hourly.filter(row => row.passing_count !== null);
  const elapsed = Math.max(0, ...valid.map(row => Number(row.observed_at_jst.slice(11, 13)) + 1));
  const contexts: Counts = Object.fromEntries(cameras.map(c => [c.location_id, []]));
  const receipts = [];
  let received = 0;
  for (const target of targets) {
    const id = target.camera.location_id;
    const { selected } = selectVersion(history(root, target), cutoff);
    if (selected?.status === "available") {
      if (target.date === yesterday) received++;
      receipts.push({ location_id: id, date: target.date, sha256: selected.content_sha256, fetched_at_jst: selected.fetched_at_jst });
      for (const row of normalize(root, target, selected)) {
        contexts[id].push(row.quality_flag === PedestrianQualityFlag.OK ? row.passing_count as number | null : null);
      }
    } else contexts[id].push(...Array(HOURS).fill(null));
  }
  if (!received && !valid.length) return { status: "awaiting_measurements", day };
  for (const values of Object.values(contexts)) values.push(...Array(elapsed).fill(null));
  for (const row of valid) contexts[row.location_id][WINDOW + Number(row.observed_at_jst.slice(11, 13))] = row.passing_count;
  for (const id of Object.keys(contexts)) contexts[id] = contexts[id].slice(-WINDOW);
  const inputId = digest(JSON.stringify({ format: "intraday-small-v1", day, receipts, hourly }));
  const summary = { day, daily_date: yesterday, daily_received: received, today_observations: valid.length, latest };
  if (previous?.input_id === inputId) return { ...summary, status: "unchanged", issued_at_jst: previous.issued_at_jst };

  const horizon = HOURS - elapsed;
  const { metadata, predictions } = predict({ contexts, horizon });
  if (metadata?.model !== "amazon/chronos-3-small") throw new Error("Expected Chronos-3 Small for intraday forecasting");
  const issued = clock();
  if (issued < cutoff) throw new Error("Clock moved backwards");
  if (!issued.startsWith(day) || Number(issued.slice(11, 13)) === 23) return { status: "day_finished", day };
  const rows = [];
  for (const { location_id } of cameras) {
    const values = predictions[location_id];
    if (!Array.isArray(values) || values.length !== horizon) throw new Error("Invalid forecast length");
    for (const [offset, count] of values.entries()) {
      if (count !== null && (!Number.isFinite(count) || count < 0)) throw new Error("Invalid forecast count");
      const target = hourStart(day, elapsed + offset);
      if (timestampJst(target) > issued) rows.push({ location_id, target_at_jst: target, predicted_count: count });
    }
  }
  const available = rows.filter(row => row.predicted_count !== null).length;
  if (!available) throw new Error("No usable forecasts");
  const version = {
    kind: "intraday", target_day_jst: day, issued_at_jst: issued, cutoff_jst: cutoff, input_id: inputId,
    daily_source: ATTRIBUTION, daily_source_url: SOURCE_PAGE, daily_receipts: receipts,
    hourly_source: hourly.length ? "local_hourly_csv" : null, hourly, metadata, rows,
  };
  const id = digest(JSON.stringify(version));
  publish(directory, id, version);
  return { ...summary, status: "published", issued_at_jst: issued, id, slots: rows.length, available };
}
