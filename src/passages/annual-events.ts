import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isIsoDate, isJstTimestamp } from "../contracts/dates.js";
import { PedestrianQualityFlag } from "../contracts/enums.js";
import { digest, history, normalize, selectVersion, timestampJst } from "./receipts.js";
import type { Camera } from "./receipts.js";
import { cameras } from "./runtime.js";

// These windows restrict eligibility. Each edition still needs its own announcement.
const CONFERENCE_CENTER = "toyama-international-conference-center";
const PROGRAMMES = {
  sanno: { days: 3, firstHour: 5, lastHour: 23 },
  owara: { days: 3, firstHour: 5, lastHour: 23 },
  fireworks: { days: 1, firstHour: 17, lastHour: 23 },
  marathon: { days: 1, firstHour: 5, lastHour: 23 },
  burikaigi: { days: 2, firstHour: 9, lastHour: 19 },
} as const;
type Series = keyof typeof PROGRAMMES;
export function isAnnualHour(id: string, hour: number) {
  if (!Object.hasOwn(PROGRAMMES, id)) throw new Error("Unknown annual event");
  const { firstHour, lastHour } = PROGRAMMES[id as Series];
  return firstHour <= hour && hour <= lastHour;
}

interface Edition {
  series_id: Series;
  date: string;
  status: "scheduled" | "held" | "cancelled";
  published_at: string;
  fetched_at: string;
  source: string;
  venue_id?: string;
  participation_id?: string;
  comparable?: boolean;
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

function firstDay(series: Series, year: number): string | undefined {
  switch (series) {
    case "sanno": return year + "-05-31";
    case "owara": return year + "-09-01";
    case "fireworks": return year + "-08-01";
    case "marathon": {
      const first = year + "-11-01";
      return shift(first, (7 - new Date(first).getUTCDay()) % 7);
    }
    case "burikaigi":
      // Only this pair has comparable dates and a verified common venue.
      if (year === 2026) return "2026-01-09";
      if (year === 2027) return "2027-01-08";
      return undefined;
  }
}

function matchDay(day: string) {
  const year = Number(day.slice(0, 4));
  for (const series of Object.keys(PROGRAMMES) as Series[]) {
    const start = firstDay(series, year);
    const previous = firstDay(series, year - 1);
    if (!start || !previous) continue;
    const index = (Date.parse(day) - Date.parse(start)) / 86_400_000;
    if (index >= 0 && index < PROGRAMMES[series].days) return { series, start, previous, index };
  }
}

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
        (row.venue_id !== undefined && (typeof row.venue_id !== "string" || !row.venue_id.trim())) ||
        (row.participation_id !== undefined && (typeof row.participation_id !== "string" || !row.participation_id.trim())) ||
        (row.comparable !== undefined && typeof row.comparable !== "boolean") ||
        !Array.isArray(row.exclude_dates) || !row.exclude_dates.every(isIsoDate) ||
        (row.cancelled_days !== undefined && (!Array.isArray(row.cancelled_days) ||
          !row.cancelled_days.every(n => Number.isInteger(n) && n >= 1 && n <= PROGRAMMES[series].days)))) {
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
  const payload = (e: Edition) => JSON.stringify([e.date, e.status, e.venue_id ?? null,
    e.participation_id ?? null, e.comparable ?? null, e.exclude_dates, e.cancelled_days ?? []]);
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
  const match = matchDay(day);
  const path = join(root, "annual-events.json");
  if (!match || !existsSync(path)) return;
  const { series, start, previous, index } = match;
  const asOf = timestampJst(cutoff);
  const rows = JSON.parse(readFileSync(path, "utf8")) as Edition[];
  if (!Array.isArray(rows)) throw new Error("Expected an annual event calendar");
  const current = edition(rows, series, start, asOf);
  const prior = edition(rows, series, previous, asOf);
  if (current?.status !== "scheduled" || prior?.status !== "held" ||
      current.cancelled_days?.includes(index + 1) || prior.cancelled_days?.includes(index + 1)) return;

  // Explicit exclusion wins; comparable:true never overrides a mismatch below.
  if (current.comparable === false || prior.comparable === false) return;
  // An optional attribute must be present on both editions and equal, or absent on both.
  if (current.venue_id !== prior.venue_id || current.participation_id !== prior.participation_id) return;

  if (series === "burikaigi" &&
      (current.venue_id !== CONFERENCE_CENTER || prior.venue_id !== CONFERENCE_CENTER)) return;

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
    if (series === "burikaigi" && !["14", "15"].includes(camera.location_id)) continue;
    const actual = read(camera, reference);
    if (!actual) continue;
    const controls: number[][] = [];
    for (let week = 1; week <= 8 && controls.length < 4; week++) {
      const date = shift(reference, -7 * week);
      const md = date.slice(5);
      if (excluded.has(date) || (md >= "04-29" && md <= "05-05") || (md >= "08-13" && md <= "08-16")) continue;
      if (md >= "12-29" || md <= "01-03") continue;
      const control = read(camera, date);
      if (control) controls.push(control);
    }
    if (controls.length < 3) continue;
    offsets[camera.location_id] = actual.map((value, h) =>
      !isAnnualHour(series, h) ? 0 : (value - median(controls.map(values => values[h]))) / 2);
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
