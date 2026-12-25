import { aggregateHours, compareValues } from "../../../../src/conversation/operations.js";
import type { Location } from "../../../../src/contracts/models.js";
import type { Selection as Conditions } from "../../../../src/conversation/contract.js";
import { shiftDate } from "../../../../src/conversation/calendar.js";
import { compareStops } from "../pulse/copilot-analysis.js";
import { reading, type DemoData, type Selection } from "./snapshot.js";

export type Plan = Selection & Pick<Conditions, "metric" | "from" | "to"> & { area?: string | null };
export const rangeMode = (pl: Plan) => pl.metric === "sum" || pl.metric === "mean";

export function limitations(q: string) {
  if (
    /(移動人数|移動した|回遊|歩いた|行った|流れた|流入|流出|向かった|移った|移動経路|何人.*歩|歩行ルート|(?<!時)(?<!時台)から.*まで.*何人)/.test(
      q,
    )
  )
    return "path";
  if (/乗車人数|降車人数|実際に乗|乗った人|乗客|乗降|乗車数|乗ったの|乗った人数/.test(q)) return "riders";
  if (/リアルタイム|今の混雑/.test(q)) return "future";
  if (/売上予想|何個売|何食売|購買人数|来店人数|来店客数|売れる数|売上高|参加者数/.test(q)) return "sales";
  return null;
}

// Both renderers use the same versioned responses from the #9 repository.
// No model supplies counts, site records, SQL, coordinates or a URL.
export function readTools(data: DemoData) {
  const timeSeries = (pl: Plan, site: Location, hour: number) => reading(data, pl, site, hour);
  function exact(pl: Plan, site: Location, hour?: number) {
    if (hour != null || !rangeMode(pl)) return timeSeries(pl, site, hour ?? pl.hour);
    return aggregateHours(pl.from, pl.to, pl.metric === "mean" ? "mean" : "sum", t => timeSeries(pl, site, t));
  }

  const display = (n: number | null) => n === null ? null : Math.round(n * 10) / 10;
  function read(pl: Plan, site: Location, hour?: number) {
    return display(exact(pl, site, hour));
  }

  const pool = (pl: Plan) => data.sites.filter(p => !pl.area || p.areaId === pl.area);
  function areaTotal(pl: Plan, areaId: string) {
    // Use complete site intervals, and round only once after combining sites.
    const sumPlan = pl.metric === "mean" ? { ...pl, metric: "sum" as const } : pl;
    const rows = pool({ ...pl, area: areaId }).flatMap(site => {
      const value = read(sumPlan, site);
      return value == null ? [] : [{ site, value }];
    });
    const total = rows.reduce((acc, row) => acc + row.value, 0);
    const value = !rows.length ? null : pl.metric === "mean"
      ? Math.round(total * 10 / (pl.to - pl.from + 1)) / 10 : total;
    return { value, sites: rows.map(row => row.site) };
  }
  const comparePlaces = (pl: Plan) => pool(pl)
    .flatMap(site => {
      const value = exact(pl, site);
      return value == null ? [] : [{ site, value }];
    })
    .sort((a, b) => b.value - a.value).map(row => row.site);

  function compareDays(pl: Plan, site: Location) {
    const now = exact(pl, site);
    const before = exact({ ...pl, date: shiftDate(pl.date, -7), forecast: false }, site);
    const { difference, percent } = compareValues(before, now);
    return { now: display(now), before: display(before), diff: display(difference), percent };
  }

  function peak(pl: Plan) {
    let max = -1;
    let best: number | undefined;
    for (let t = pl.from; t <= pl.to; t++) {
      const values = pl.places.map(site => timeSeries(pl, site, t));
      if (!values.every(n => n != null)) continue;
      const sum = values.reduce((a, b) => a + b, 0);
      if (sum > max) { best = t; max = sum; }
    }
    return best;
  }

  const transitAccess = (pl: Plan) =>
    compareStops(pl.places, data.access, data.stops, data.days.get(pl.date)!.feed, pl.hour, "富山地方鉄道 市内電車 GTFS");
  return { read, exact, areaTotal, pool, comparePlaces, compareDays, peak, timeSeries, transitAccess };
}
