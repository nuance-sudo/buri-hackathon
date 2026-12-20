import type { Location } from "../../../../src/contracts/models.js";
import type { Selection as Conditions } from "../../../../src/conversation/contract.js";
import { shiftDate } from "../../../../src/conversation/calendar.js";
import { compareStops } from "../pulse/copilot-analysis.js";
import { reading, type DemoData, type Selection } from "./snapshot.js";

type Plan = Selection & Pick<Conditions, "metric" | "from" | "to"> & { area?: string | null };
export const hours = Array.from({ length: 24 }, (_, i) => i);
export const rangeMode = (pl: Plan) => pl.metric === "sum" || pl.metric === "mean";

// Both renderers use the same versioned responses from the #9 repository.
// No model supplies counts, site records, SQL, coordinates or a URL.
export function readTools(data: DemoData) {
  const timeSeries = (pl: Plan, site: Location, hour: number) => reading(data, pl, site, hour);
  function read(pl: Plan, site: Location, hour?: number) {
    if (hour != null || !rangeMode(pl)) return timeSeries(pl, site, hour ?? pl.hour);
    let total = 0;
    for (let t = pl.from; t <= pl.to; t++) {
      const value = timeSeries(pl, site, t);
      if (value == null) return null;
      total += value;
    }
    return pl.metric === "mean" ? Math.round(total * 10 / (pl.to - pl.from + 1)) / 10 : total;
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
      const value = read(pl, site);
      return value == null ? [] : [{ site, value }];
    })
    .sort((a, b) => b.value - a.value).map(row => row.site);

  function compareDays(pl: Plan, site: Location) {
    const now = read(pl, site);
    const before = read({ ...pl, date: shiftDate(pl.date, -7), forecast: false }, site);
    return { now, before, diff: now == null || before == null ? null : Math.round((now - before) * 10) / 10 };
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
  return { read, areaTotal, pool, comparePlaces, compareDays, peak, timeSeries, transitAccess };
}
