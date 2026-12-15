import type {
  CalendarDayType, Location, LocationContextItem, PedestrianMapRow, PedestrianProfile, Provenance,
} from "../../../../src/contracts/models.js";

export const number = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 1 });
export const fmt = (value: number | null | undefined, unit = "") => value == null ? "—" : number.format(value) + unit;
export const percent = (value: number | null | undefined) => fmt(value == null ? null : value * 100, "%");
export const signed = (value: number | null, unit = "") => value == null ? "算出不可" : (value > 0 ? "+" : "") + fmt(value, unit);
export const hourLabel = (hour: number) => String(hour).padStart(2, "0") + ":00";
export const areaName = (area: string) => ({ "1": "駅エリア", "2": "総曲輪エリア" }[area] ?? area);
export const areaColor = (area: string) => area === "1" || area === "SYN_A" ? "#69def0" : "#ffa487";

const VOLUME_STOPS: readonly [number, [number, number, number]][] = [
  [0, [0x4c, 0x81, 0xf2]],
  [0.125, [0x27, 0xdc, 0xe5]],
  [0.35, [0xf4, 0xe5, 0x6b]],
  [0.625, [0xff, 0x9b, 0x52]],
  [1, [0xff, 0x54, 0x59]],
];

function mixHex(stops: readonly [number, [number, number, number]][], t: number): string {
  const clamped = Math.max(stops[0][0], Math.min(stops[stops.length - 1][0], t));
  for (let i = 0; i < stops.length - 1; i++) {
    const [a, ca] = stops[i];
    const [b, cb] = stops[i + 1];
    if (clamped <= b) {
      const k = b === a ? 0 : (clamped - a) / (b - a);
      const rgb = ca.map((v, idx) => Math.round(v + (cb[idx] - v) * k));
      return "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
    }
  }
  return "#ff5459";
}

export function volumeColor(value: number | null, maxValue: number): string {
  if (value === null) return "#9da6ad";
  if (value <= 0) return "#4c81f2";
  return mixHex(VOLUME_STOPS, value / Math.max(1, maxValue));
}

const DIFF_STOPS: readonly [number, [number, number, number]][] = [
  [-1, [0x4c, 0x81, 0xf2]],
  [-0.1, [0xe6, 0xe9, 0xed]],
  [0.1, [0xe6, 0xe9, 0xed]],
  [0.55, [0xff, 0x9b, 0x52]],
  [1.2, [0xff, 0x54, 0x59]],
];

export function diffColor(delta: number | null, rate: number | null): string {
  if (delta === null) return "#9da6ad";
  if (rate === null) return delta > 0 ? "#ff9b52" : delta < 0 ? "#4c81f2" : "#e6e9ed";
  return mixHex(DIFF_STOPS, rate);
}

export function compactDayTotal(total: number | null): string {
  if (total === null) return "欠測";
  if (total >= 10000) return `${(total / 10000).toFixed(1)}万`;
  return number.format(total);
}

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

export function measuredSlots(rows: readonly PedestrianMapRow[]): Slots {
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

export function shortEventLabel(name: string): string {
  const cleaned = name
    .replace(/^第\d+回\s*/, "")
    .replace(/^全日本/, "")
    .replace(/^超絶！ザ・/, "")
    .replace(/\s+VOL\d+$/i, "")
    .trim();
  return [...cleaned].slice(0, 4).join("");
}

export function shortName(site: Location) {
  const name = site.displayName.replace(/^\d{2}\s+/, "");
  const qualifier = name.match(/[(（]([^()（）]+)[)）]$/)?.[1];
  return qualifier?.endsWith("前") ? qualifier : name;
}
