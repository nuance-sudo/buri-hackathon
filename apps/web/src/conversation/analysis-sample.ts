import { analysisKind, rankHours, sample } from "../../../../src/conversation/analysis.js";
import type { Turn } from "../../../../src/conversation/contract.js";
import { comparisonDates } from "../../../../src/passages/attributes.js";
import { readTools, rangeMode, type Plan } from "./read-tools.js";
import type { DemoData } from "./snapshot.js";

// Use exactly the map's version-checked rows and attribute selection. No raw
// camera records, coordinates or transit stop identifiers leave the browser.
export async function projectAnalysis(data: DemoData, t: Turn, pl: Plan, signal: AbortSignal,
  publicSite = false) {
  const kind = analysisKind(t);
  if (!kind) return;
  if (publicSite) {
    if (data.synthetic || !data.version || !/^toyama-[0-9a-f]{16}$/.test(data.version)) return;
  } else if (!data.synthetic) return;
  const { exact } = readTools(data);
  const dates = comparisonDates(pl.date);
  const best = kind === "best";
  const context = !best && !rangeMode(pl);
  const rows = pl.places.map(site => ({
    id: site.locationId,
    hourly: best ? Array.from({ length: pl.to - pl.from + 1 }, (_, i) => exact(pl, site, pl.from + i)) : [],
  }));
  const top = rankHours(pl.from, rows)[0];
  await Promise.all([(!best || top) && data.ensureUsual(pl.date, signal),
    context && data.ensurePrior(pl.date, true, signal), context && data.ensureAccess(signal)]);
  signal.throwIfAborted();
  const rain = (date: string) => context ? data.weatherByDate.get(date)?.find(
    row => row.hourJst === pl.hour && row.metricKey === "precipitation_mm")?.value ?? null : null;
  return sample.parse({
    version: data.version ?? "local-synthetic",
    rain: rain(pl.date), priorRain: rain(dates[0]),
    festival: !best && data.festival?.session.dateJst === pl.date &&
      (context ? pl.hour >= 10 && pl.hour <= 15 : pl.from <= 15 && pl.to >= 10) &&
      pl.places.some(site => site.locationId === "17"),
    sites: pl.places.map((site, index) => {
      const stop = context && data.access.find(row => row.cameraLocationId === site.locationId && row.distanceRank === 1);
      return {
        ...rows[index], current: best ? null : exact(pl, site),
        previous: dates.map(date => best && top?.id !== site.locationId ? null :
          exact({ ...pl, date }, site, top?.hour)),
        departures: stop ? data.days.get(pl.date)?.feed.byHour.get(pl.hour)?.get(stop.stopLocationId) ?? null : null,
      };
    }),
  });
}
