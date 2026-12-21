import { describe, expect, it } from "vitest";
import { openSnapshot, reading } from "../../../apps/web/src/conversation/snapshot.js";
import { VERSION_CHANGED } from "../../../apps/web/src/api/client.js";
import { readTools } from "../../../apps/web/src/conversation/read-tools.js";

const today = "2026-06-20", prior = "2026-06-13";
const rows = (...items) => ({ items, dataClassification: "synthetic_fixture" });
function source(dates = [prior, today]) {
  const calls = [];
  const latest = dates.at(-1);
  const data = (path, date = latest) => {
    switch (path) {
      case "locations": return rows(...["09", "17", "20"].map(locationId => ({ locationId, locationType: "camera" })),
        { locationId: "v", locationType: "event_venue" }, { locationId: "s", locationType: "tram_stop" });
      case "pedestrian-dates": return rows(...dates.map(observedDateJst => ({ observedDateJst, validLocationCount: 1 })),
        { observedDateJst: "2026-06-25", validLocationCount: 0 });
      case "transit-network": return rows({ id: "network" });
      case "forecast": return { days: [{ day: "2026-06-21", primary: "chronos_small", publishedAs: "chronos_small",
        models: [{ id: "latest" }], sites: [] }, { day: "2026-06-22", recalculated: true }] };
      case "pedestrian-counts": return rows({ locationId: "17", hourJst: 11, passingCount: date === prior ? 0 : 120 },
        { locationId: "17", hourJst: 12, passingCount: 0, qualityFlag: "device_outage_notice" });
      case "weather-hourly": return rows({ hourJst: 11, value: date === prior ? 16 : 21 });
      case "transit-stop-hourly": return rows({ serviceDateJst: date, stopId: "s", hourJst: 11, scheduledDepartures: 3 });
      case "events": return rows({ eventName: "スゴ技", sessions: [{ dateJst: prior }], venueLocationId: "v" });
      case "location-tram-access": return rows();
      case "map-bootstrap": return {
        date: latest, locations: data("locations"), dates: data("pedestrian-dates"), network: data("transit-network"),
        forecast: data("forecast"), counts: data("pedestrian-counts"), weather: data("weather-hourly"),
        departures: data("transit-stop-hourly"),
      };
      default: throw new Error(path);
    }
  };
  const api = {
    calls, version: "v1", mismatch: "",
    request: async (path, query) => {
      calls.push(path);
      return { result: data(path, String(query?.dateFrom ?? query?.date ?? latest)),
        version: api.mismatch === path ? "v2" : api.version };
    },
  };
  return api;
}

describe("conversation map startup", () => {
  const signal = new AbortController().signal;
  it.each([false, true])("serves the same map and reads comparison details on demand (bundle=%s)", async bundled => {
    const api = source();
    const map = await openSnapshot(api.request, signal, bundled);
    expect(api.calls).toEqual(bundled ? ["map-bootstrap"] : [
      "locations", "pedestrian-dates", "transit-network", "forecast",
      "pedestrian-counts", "weather-hourly", "transit-stop-hourly",
    ]);
    const place = map.sites[1];
    const plan = { date: today, places: [place], hour: 11, age: null, metric: "hour", from: 0, to: 23 };
    expect(map.sites.map(s => s.locationId)).toEqual(["09", "17", "20"]);
    expect(map.stops[0].locationId).toBe("s");
    expect(map.calendar.latest).toBe(today);
    expect([...map.predictions.keys()]).toEqual(["2026-06-21"]);
    expect(map.days.get(today)?.feed.byHour.get(11)?.get("s")).toBe(3);
    expect(reading(map, plan, place, 12)).toBeNull();
    expect(map.measured.has(prior)).toBe(false);
    api.calls.length = 0;
    await map.ensure(today, signal);
    await map.ensurePrior(today, false, signal);
    expect(api.calls).toEqual(["pedestrian-counts"]);
    expect(readTools(map).compareDays(plan, place)).toEqual({ before: 0, now: 120, diff: 120, percent: null });
    await map.ensurePrior(today, true, signal);
    await map.ensurePrior(today, true, signal);
    await map.ensureAccess(signal);
    await map.ensureAccess(signal);
    expect(api.calls).toEqual(["pedestrian-counts", "weather-hourly", "location-tram-access"]);
    expect(map.weatherByDate.get(prior)?.[0].value).toBe(16);
    await map.ensure(prior, signal);
    await map.ensure(prior, signal);
    expect(api.calls.slice(3)).toEqual(["events", "transit-stop-hourly"]);
    expect(map.festival?.venue.locationId).toBe("v");
  });
  it.each([[today, 7], [prior, 8]])("does not fetch missing weeks on %s", async (day, count) => {
    const api = source([day]);
    const map = await openSnapshot(api.request, signal, false);
    await map.ensurePrior(day, true, signal);
    expect(api.calls).toHaveLength(count);
    expect(Boolean(map.festival)).toBe(day === prior);
  });
  it("does not use a different version or cache interrupted data", async () => {
    const api = source();
    api.mismatch = "transit-network";
    await expect(openSnapshot(api.request, signal, false)).rejects.toThrow(VERSION_CHANGED);
    const map = await openSnapshot(api.request, signal, true);
    api.mismatch = "pedestrian-counts";
    await expect(map.ensurePrior(today, false, signal)).rejects.toThrow(VERSION_CHANGED);
    expect(map.measured.has(prior)).toBe(false);
    api.mismatch = "";
    await expect(map.ensurePrior(today, false, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    expect(map.measured.has(prior)).toBe(false);
    await map.ensurePrior(today, false, signal);
    expect(map.measured.has(prior)).toBe(true);
  });
});
