import type { Location, TramAccess } from "../../../../src/contracts/models.js";
import { ageLabels } from "../../../../src/passages/attributes.js";
import { fmt, slotAt } from "./analysis.js";
import type { TramFeed } from "../tram/analysis.js";

export type Intent = "age" | "total" | "compare" | "tram";
export type Answer = { title: string; rows: [string, string][]; note: string; source: string };
type SitePair = [Location, Location];
type Slots = Parameters<typeof slotAt>[0];
const suspect = (quality: string) => quality === "all_zero_unannotated" || quality === "device_outage_notice";

export function comparePassages(pair: SitePair, slots: Slots, current: number, age: number | null,
  peak: boolean, source: string): { answer: Answer; hour?: number } {
  const label = age === null ? "全体" : "推定" + ageLabels[age];
  const hours = peak ? [11, 12, 13, 14, 15] : [current];
  let hour = current;
  let max = -1;
  for (const h of hours) {
    const [a, b] = pair.map(site => slotAt(slots, site, h));
    if (a.value === null || b.value === null || suspect(a.quality) || suspect(b.quality)) {
      const site = a.value === null || suspect(a.quality) ? pair[0] : pair[1];
      return { answer: { title: label + "の通過数を比較できません", rows: [],
        note: site.displayName + "の" + h + "時台に有効な値がありません。別の日付や全体の通過数をお試しください。", source } };
    }
    if (a.value + b.value > max) {
      max = a.value + b.value;
      hour = h;
    }
  }
  const title = peak ? label + "のピークは" + hour + "時台です" : hour + "時台の" + label + "の通過数";
  return { hour, answer: {
    title, rows: pair.map(site => [site.displayName, fmt(slotAt(slots, site, hour).value, " 件")]),
    note: (peak ? "11〜15時台の2地点合計が最大の時刻（同数は最初）。" : "") + "往復や重複を含む延べ通過数です。",
    source,
  } };
}

export function compareStops(pair: readonly Location[], access: readonly TramAccess[], stops: readonly Location[],
  feed: TramFeed, hour: number, source: string): Answer | undefined {
  const rows: Answer["rows"] = [];
  for (const site of pair) {
    const nearest = access.find(row => row.cameraLocationId === site.locationId && row.distanceRank === 1);
    const stop = stops.find(s => s.locationId === nearest?.stopLocationId);
    if (!nearest || !stop) return;
    const count = feed.byHour.get(hour)?.get(stop.locationId);
    rows.push([site.displayName, stop.displayName + " · 約" + Math.round(nearest.distanceMeters) + "m · " +
      (count == null ? "予定不明" : count + "本")]);
  }
  return {
    title: "最寄りの電停と" + hour + "時台の発車予定",
    rows,
    note: "参照位置からの直線距離です。予定本数から実際の運行や乗降人数は分かりません。",
    source,
  };
}
