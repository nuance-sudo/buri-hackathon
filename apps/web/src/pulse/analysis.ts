import type {
  CalendarDayType, Location, LocationContextItem, PedestrianCount, PedestrianProfile, Provenance,
} from "../../../../src/contracts/models.js";

export const number = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 1 });
export const fmt = (value: number | null | undefined, unit = "") => value == null ? "—" : number.format(value) + unit;
export const percent = (value: number | null | undefined) => fmt(value == null ? null : value * 100, "%");
export const signed = (value: number | null, unit = "") => value == null ? "算出不可" : (value > 0 ? "+" : "") + fmt(value, unit);
export const hourLabel = (hour: number) => String(hour).padStart(2, "0") + ":00";
export const areaName = (area: string) => ({ "1": "駅エリア", "2": "総曲輪エリア" }[area] ?? area);
export const areaColor = (area: string) => area === "1" || area === "SYN_A" ? "#69def0" : "#ffa487";

export function observationState(value: number | null) {
  return value === null ? "missing" : value === 0 ? "zero" : "positive";
}

export function observationLabel(value: number | null) {
  return value === null ? "未計測" : value === 0 ? "0 (実測)" : fmt(value);
}

export function difference(value: number | null, baseline: number | null) {
  const delta = value === null || baseline === null ? null : value - baseline;
  return { delta, rate: delta === null || !baseline ? null : delta / baseline };
}

export function rateLabel(change: ReturnType<typeof difference>) {
  return change.delta === null ? "算出不可" : change.rate === null ? "未定義" : signed(change.rate * 100, "%");
}

type Slot = { value: number | null; quality: string; notice?: string | null };
type Slots = ReadonlyMap<string, Slot>;
const slotKey = (id: string, hour: number) => `${id}/${hour}`;

export function measuredSlots(rows: readonly PedestrianCount[]): Slots {
  return new Map(rows.map((row) => [slotKey(row.locationId, row.hourJst),
    { value: row.passingCount, quality: row.qualityFlag, notice: row.noticeText }]));
}

export function averageSlots(rows: readonly PedestrianProfile[], dayType: CalendarDayType): Slots {
  const groups = new Map<string, { sum: number; valid: number; missing: number }>();
  for (const row of rows) {
    if (row.calendarDayType !== dayType) continue;
    const key = slotKey(row.locationId, row.hourJst);
    const group = groups.get(key) ?? { sum: 0, valid: 0, missing: 0 };
    group.sum += row.totalPassingCount ?? 0;
    group.valid += row.validSampleCount;
    group.missing += row.missingSampleCount;
    groups.set(key, group);
  }
  return new Map([...groups].map(([key, group]) => [key, {
    value: group.valid ? group.sum / group.valid : null,
    quality: `有効 ${group.valid} 件 / 欠測 ${group.missing} 件`,
  }]));
}

export function slotAt(slots: Slots, site: Pick<Location, "locationId">, hour: number): Slot {
  return slots.get(slotKey(site.locationId, hour)) ?? { value: null, quality: "観測枠なし" };
}

export function totalAt(sites: readonly Location[], slots: Slots, hour: number) {
  const counts = sites.map((site) => slotAt(slots, site, hour).value);
  const missing = counts.filter((count) => count === null).length;
  return { value: missing === sites.length ? null : counts.reduce<number>((total, count) => total + (count ?? 0), 0), missing };
}

export function waveform(values: readonly (number | null)[], x: (index: number) => number, y: (value: number) => number) {
  let flowing = false;
  return values.flatMap((value, index) => {
    if (value === null) { flowing = false; return []; }
    const prefix = flowing ? "L" : "M";
    flowing = true;
    return [`${prefix}${x(index)},${y(value)}`];
  }).join(" ");
}

const metrics = [
  ["周辺人口", " 人", (item?: LocationContextItem) => item?.mesh?.populationWeightedSum],
  ["社会増減", " 人", (item?: LocationContextItem) => item?.mesh?.socialChangeNetWeightedSum],
  ["Overture POI", " 件", (item?: LocationContextItem) => item?.urban?.poiTotalCount],
  ["歩行者系道路比", "%", (item?: LocationContextItem) => item?.urban?.roadPedestrianRatio == null ? null : item.urban.roadPedestrianRatio * 100],
  ["市営駐車場", " 施設", (item?: LocationContextItem) => item?.urban?.municipalParkingCount],
  ["最寄りセンサス 24h", " 台", (item?: LocationContextItem) => item?.urban?.censusNearestVolume24h],
] as const;

export function compareLocations(primary: Slot, baseline: Slot, left?: LocationContextItem, right?: LocationContextItem) {
  return { flow: difference(primary.value, baseline.value), metrics: metrics.map(([label, unit, get]) => {
    const a = get(left) ?? null;
    const b = get(right) ?? null;
    const scale = Math.max(1, Math.abs(a ?? 0), Math.abs(b ?? 0));
    return { label, unit, a, b, widthA: Math.abs(a ?? 0) / scale, widthB: Math.abs(b ?? 0) / scale };
  }) };
}

export function sourceLines(source: Provenance): string[] {
  return [...new Set([source.sourceName.trim(), source.attributionText.trim()].filter(Boolean))];
}

export function uniqueSources(sources: readonly Provenance[]): Provenance[] {
  return [...new Map(sources.map((source) => [
    JSON.stringify([source.sourceId, source.datasetVersion, source.sourceName]), source,
  ])).values()];
}

export function shortName(site: Location) {
  const name = site.displayName.replace(/^\d{2}\s+/, "");
  const qualifier = name.match(/[(（]([^()（）]+)[)）]$/)?.[1];
  return qualifier?.endsWith("前") ? qualifier : name;
}
