import type { PedestrianCount } from "../contracts/models.js";

export type Dimension = "age" | "sex";

const groupsByDimension = {
  age: [
    ["age0Count", "0〜9歳"], ["age10Count", "10代"], ["age20Count", "20代"],
    ["age30Count", "30代"], ["age40Count", "40代"], ["age50Count", "50代"],
    ["age60Count", "60代"], ["age70PlusCount", "70歳以上"],
  ],
  sex: [["maleCount", "男性"], ["femaleCount", "女性"]],
} as const;

export const ageLabels = groupsByDimension.age.map(([, label]) => label);
export const sexLabels = groupsByDimension.sex.map(([, label]) => label);

export interface Day {
  date: string;
  status: "ok" | "zero" | "missing" | "unsupported" | "outage" | "unclassified" | "invalid" | "suspect";
  total: number | null;
  classified: number | null;
  coverage: number | null;
  counts: number[] | null;
}

interface Metric {
  count: number | null;
  mean: number | null;
  delta: number | null;
  rate: number | null;
}

export type Group = Metric & { label: string; share: number | null; baselineShare: number | null; points: number | null };

const sum = (values: readonly number[]) => values.reduce((total, count) => total + count, 0);
const ratio = (numerator: number | null, denominator: number | null) =>
  numerator !== null && denominator !== null && denominator > 0 ? numerator / denominator : null;

export function comparisonDates(date: string): string[] {
  // Use UTC only for arithmetic on the calendar date, without converting a JST observation.
  const anchor = Date.parse(date + "T00:00:00Z");
  return [1, 2, 3, 4].map(weeks => new Date(anchor - weeks * 7 * 86_400_000).toISOString().split("T")[0]);
}

function summarizeDay(
  date: string, rows: readonly PedestrianCount[], expectedHours: number, dimension: Dimension, supported: boolean,
): Day {
  const empty = { date, total: null, classified: null, coverage: null, counts: null };
  const hours = new Set(rows.map(row => row.hourJst));
  if (rows.length !== hours.size) return { ...empty, status: "invalid" };
  if (rows.some(row => row.qualityFlag === "all_zero_unannotated")) return { ...empty, status: "suspect" };
  const outage = rows.some(row => row.qualityFlag === "device_outage_notice");
  const totals = rows.map(row => row.passingCount);
  if (hours.size !== expectedHours || rows.some(row => row.qualityFlag === "missing_source_file") ||
      !totals.every(count => count !== null)) {
    return { ...empty, status: outage ? "outage" : "missing" };
  }

  const total = sum(totals);
  const observed = { ...empty, total };
  if (!supported) return { ...observed, status: "unsupported" };
  if (outage) return { ...observed, status: "outage" };

  const byHour = rows.map(row => groupsByDimension[dimension].map(([key]) => row[key]));
  if (!byHour.every((counts): counts is number[] => counts.every(count => count !== null))) {
    return { ...observed, status: "missing" };
  }
  const classifiedByHour = byHour.map(sum);
  if (classifiedByHour.some((count, i) => count > totals[i])) return { ...observed, status: "invalid" };

  const classified = sum(classifiedByHour);
  const coverage = ratio(classified, total);
  if (classifiedByHour.some((count, i) => count === 0 && totals[i] > 0)) {
    return { ...observed, status: "unclassified", classified, coverage };
  }
  const counts = groupsByDimension[dimension].map((_, i) => sum(byHour.map(hour => hour[i])));
  return { ...observed, status: total === 0 ? "zero" : "ok", counts, classified, coverage };
}

function supportsGroups(locationId: string, flag: boolean | null) {
  return flag !== false && locationId !== "06" && locationId !== "07";
}

export function attributeHour(date: string, row: PedestrianCount | undefined, dimension: Dimension, supported: boolean) {
  return summarizeDay(date, row ? [row] : [], 1, dimension, !!row && supportsGroups(row.locationId, supported));
}

// Validate each hour independently, including duplicates, before projecting a map or chart.
export function ageHours(rows: readonly PedestrianCount[], date: string,
                         sites: readonly { locationId: string; supportsAttributes: boolean | null }[]) {
  const supported = new Map(sites.map(s => [s.locationId, supportsGroups(s.locationId, s.supportsAttributes)]));
  const groups = new Map<string, PedestrianCount[]>();
  for (const row of rows) {
    if (row.observedDateJst !== date || !supported.has(row.locationId)) continue;
    const key = row.locationId + "/" + row.hourJst;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return new Map(Array.from(groups, ([key, group]) =>
    [key, summarizeDay(date, group, 1, "age", supported.get(group[0].locationId)!)]));
}

function metric(count: number | null, baseline: number[]): Metric {
  const mean = ratio(sum(baseline), baseline.length);
  const delta = count !== null && mean !== null ? count - mean : null;
  return { count, mean, delta, rate: ratio(delta, mean) };
}

export function compareAttributes(
  rows: readonly PedestrianCount[], locationId: string, date: string, start: number, end: number,
  dimension: Dimension, supportsAttributes: boolean | null,
) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > 24 || start >= end) {
    throw new RangeError("Expected a nonempty interval of JST hours from 0 to 24.");
  }
  const dates = comparisonDates(date);
  const selected = new Map<string, PedestrianCount[]>([date, ...dates].map(day => [day, []]));
  for (const row of rows) {
    if (row.locationId === locationId && row.hourJst >= start && row.hourJst < end) {
      selected.get(row.observedDateJst)?.push(row);
    }
  }
  const supported = supportsGroups(locationId, supportsAttributes);
  const summarize = (day: string) => summarizeDay(day, selected.get(day) ?? [], end - start, dimension, supported);
  const current = summarize(date);
  const days = dates.map(summarize);

  const baselineTotals = days.flatMap(day => day.total === null ? [] : [day.total]);
  const baselineGroups = days.filter(day => day.counts !== null);
  const baselineClassified = sum(baselineGroups.map(day => day.classified!));
  const baselineCoverage = ratio(baselineClassified, sum(baselineGroups.map(day => day.total!)));
  const groups = groupsByDimension[dimension].map(([_, label], index): Group => {
    const baseline = baselineGroups.map(day => day.counts![index]);
    const count = current.counts?.[index] ?? null;
    const share = ratio(count, current.classified);
    const baselineShare = ratio(sum(baseline), baselineClassified);
    const points = share !== null && baselineShare !== null ? (share - baselineShare) * 100 : null;
    return { label, ...metric(count, baseline), share, baselineShare, points };
  });
  return {
    current, days, total: metric(current.total, baselineTotals), groups,
    validTotalDays: baselineTotals.length, validGroupDays: baselineGroups.length, baselineCoverage,
  };
}
