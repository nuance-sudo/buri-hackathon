import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isIsoDate, isJstTimestamp } from "../contracts/dates.js";
import { PedestrianQualityFlag } from "../contracts/enums.js";
import { digest, history, normalize, selectVersion, timestampJst } from "./receipts.js";
import type { Camera } from "./receipts.js";
import { cameras } from "./runtime.js";

// Fixed three-day programmes only. Do not infer that a future edition will take place.
const STARTS = { sanno: "05-31", owara: "09-01" } as const;
type Series = keyof typeof STARTS;
interface Edition {
  series_id: Series;
  date: string;
  status: "scheduled" | "held" | "cancelled";
  published_at: string;
  fetched_at: string;
  source: string;
  exclude_dates: string[];
  cancelled_days?: number[];
}

export interface AnnualEvent {
  series_id: string;
  day_index: number;
  profile_sha256: string;
  offsets: Record<string, number[]>;
}

const shift = (date: string, days: number) =>
  new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

function edition(rows: Edition[], series: Series, date: string, cutoff: string) {
  const eligible: Edition[] = [];
  for (const row of rows) {
    if (row.series_id !== series) continue;
    if (!isIsoDate(row.date)) throw new Error("Invalid annual event date");
    if (row.date.slice(0, 4) !== date.slice(0, 4)) continue;
    if (!isJstTimestamp(row.published_at) || !isJstTimestamp(row.fetched_at)) {
      throw new Error("Invalid annual event timestamp");
    }
    const published = timestampJst(row.published_at);
    const fetched = timestampJst(row.fetched_at);
    if (published > cutoff || fetched > cutoff) continue;
    if (published > fetched || !["scheduled", "held", "cancelled"].includes(row.status) ||
        typeof row.source !== "string" || !/^https:\/\/[^/\s]+/.test(row.source) ||
        !Array.isArray(row.exclude_dates) || !row.exclude_dates.every(isIsoDate) ||
        (row.cancelled_days !== undefined && (!Array.isArray(row.cancelled_days) ||
          !row.cancelled_days.every(n => [1, 2, 3].includes(n))))) {
      throw new Error("Invalid annual event record");
    }
    eligible.push(row);
  }
  // First select the newest public version, then check conflicts within it.
  // Conflicting obsolete versions cannot override a later correction.
  eligible.sort((a, b) =>
    timestampJst(b.published_at).localeCompare(timestampJst(a.published_at)) ||
    timestampJst(a.fetched_at).localeCompare(timestampJst(b.fetched_at)));
  const [selected] = eligible;
  if (!selected) return;
  const payload = (e: Edition) => JSON.stringify([e.date, e.status, e.exclude_dates, e.cancelled_days ?? []]);
  for (const candidate of eligible.slice(1)) {
    if (timestampJst(candidate.published_at) !== timestampJst(selected.published_at)) break;
    if (payload(candidate) !== payload(selected)) throw new Error("Conflicting annual event revisions");
  }
  // A postponement supersedes the scheduled date, even if it moves outside our window.
  return selected.date === date ? selected : undefined;
}

function median(values: number[]) {
  values.sort((a, b) => a - b);
  return values.length === 3 ? values[1] : (values[1] + values[2]) / 2;
}

export function annualForDay(root: string, day: string, cutoff: string): AnnualEvent | undefined {
  const year = Number(day.slice(0, 4));
  const series = (Object.keys(STARTS) as Series[]).find(id =>
    day >= year + "-" + STARTS[id] && day <= shift(year + "-" + STARTS[id], 2));
  const path = join(root, "annual-events.json");
  if (!series || !existsSync(path)) return;
  const asOf = timestampJst(cutoff);
  const rows = JSON.parse(readFileSync(path, "utf8")) as Edition[];
  if (!Array.isArray(rows)) throw new Error("Expected an annual event calendar");
  const start = year + "-" + STARTS[series];
  const index = (Date.parse(day) - Date.parse(start)) / 86_400_000;
  const current = edition(rows, series, start, asOf);
  const prior = edition(rows, series, (year - 1) + "-" + STARTS[series], asOf);
  if (current?.status !== "scheduled" || prior?.status !== "held" ||
      current.cancelled_days?.includes(index + 1) || prior.cancelled_days?.includes(index + 1)) return;

  const reference = shift(prior.date, index);
  const excluded = new Set(prior.exclude_dates);
  const offsets: Record<string, number[]> = {};
  const inputs: string[][] = [];
  const read = (camera: Camera, date: string) => {
    const target = { camera, date };
    const { selected } = selectVersion(history(root, target), asOf);
    if (selected?.status !== "available" || !selected.content_sha256) return;
    const points = normalize(root, target, selected);
    if (!points.every(p => p.quality_flag === PedestrianQualityFlag.OK &&
        typeof p.passing_count === "number" && Number.isSafeInteger(p.passing_count))) return;
    inputs.push([camera.location_id, date, selected.fetched_at_jst, selected.content_sha256]);
    return points.map(p => p.passing_count as number);
  };
  for (const camera of cameras) {
    const actual = read(camera, reference);
    if (!actual) continue;
    const controls: number[][] = [];
    for (let week = 1; week <= 8 && controls.length < 4; week++) {
      const date = shift(reference, -7 * week);
      const md = date.slice(5);
      if (excluded.has(date) || (md >= "04-29" && md <= "05-05") || (md >= "08-13" && md <= "08-16")) continue;
      const previous = read(camera, date);
      if (previous) controls.push(previous);
    }
    if (controls.length < 3) continue;
    offsets[camera.location_id] = actual.map((value, h) =>
      h < 5 ? 0 : (value - median(controls.map(values => values[h]))) / 2);
  }
  if (!Object.keys(offsets).length) return;
  return {
    series_id: series, day_index: index + 1, offsets,
    profile_sha256: digest(JSON.stringify({ current, prior, reference, inputs, offsets })),
  };
}

export function adjustedCount(value: number | null, offset: number) {
  return value === null ? null : Math.max(0, value + offset);
}
