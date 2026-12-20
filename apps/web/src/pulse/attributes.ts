import { useMemo, useState } from "react";
import type { AnalyticsResult, Location, PedestrianCount } from "../../../../src/contracts/models.js";
import { ageHours, compareAttributes, comparisonDates, type Day, type Dimension } from "../../../../src/passages/attributes.js";
import { useApi } from "../api/client.js";

export const small = (value: number | null) => value !== null && value > 0 && value < 5;

const statusLabels: Record<Day["status"], string> = {
  ok: "分類あり", zero: "計測ゼロ", missing: "欠測", unsupported: "属性非対応",
  outage: "機器障害の注記あり", unclassified: "分類なしの時間あり",
  invalid: "件数の不整合", suspect: "終日ゼロ・計測状態不明",
};
export const status = (day: Day) => day.status === "missing" && day.total !== null ? "属性の欠測" : statusLabels[day.status];

const pinLabels: Partial<Record<Day["status"], string>> = {
  unclassified: "分類なし", suspect: "状態不明", outage: "障害注記", invalid: "不整合",
};

export function ageSlots(rows: readonly PedestrianCount[], date: string, sites: readonly Location[], age: number | null) {
  return new Map(Array.from(ageHours(rows, date, sites, age !== null && age >= 8 ? "sex" : "age"), ([key, day]) => [key, {
    value: age === null ? day.total : day.counts?.[age >= 8 ? age - 8 : age] ?? null, quality: pinLabels[day.status] ?? status(day),
  }]));
}

const palettes = {
  age: ["#a5d7ff", "#61e7d5", "#aee57e", "#ffce65", "#ff9976", "#f78ec7", "#bf9bff", "#8dacf9"],
  sex: ["#61e7d5", "#ffce65"],
};

export function useAttributes(site: Location | undefined, date: string, hour: number, enabled: boolean,
                              other: Location | undefined, age: number | null, setAge: (value: number | null) => void,
                              snapshot?: { version?: string }) {
  const [dimension, setDimension] = useState<Dimension>("age");
  const [duration, setDuration] = useState(1);
  const end = Math.min(24, hour + duration);
  const range = { dateFrom: date < "0000-01-29" ? "0000-01-01" : comparisonDates(date)[3], dateTo: date };
  const rows = useApi<AnalyticsResult<PedestrianCount>>("pedestrian-counts",
    { locationId: site?.locationId, ...range }, enabled && !!site, snapshot);
  const otherRows = useApi<AnalyticsResult<PedestrianCount>>("pedestrian-counts",
    { locationId: other?.locationId, ...range }, enabled && !!other, snapshot);
  const report = useMemo(() => site && rows?.result && compareAttributes(rows.result.items, site.locationId,
    date, hour, end, other ? "age" : dimension, site.supportsAttributes), [site, date, rows, hour, end, dimension, other]);
  const otherReport = useMemo(() => other && otherRows?.result && compareAttributes(otherRows.result.items,
    other.locationId, date, hour, end, "age", other.supportsAttributes), [other, otherRows, date, hour, end]);
  return { rows, report, otherRows, otherReport, age, setAge, date, dimension, setDimension, end, setDuration, colors: palettes[dimension] };
}

export type Attributes = ReturnType<typeof useAttributes>;
