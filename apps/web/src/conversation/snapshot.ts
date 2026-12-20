import { useEffect, useRef, useState } from "react";
import type { AnalyticsResult, Event, Location, PedestrianCount, PedestrianDateSummary,
  TramAccess, TramNetwork, TransitHourResponse, WeatherHour } from "../../../../src/contracts/models.js";
import type { ForecastResponse } from "../../../../src/contracts/forecast.js";
import { ageLabels, comparisonDates } from "../../../../src/passages/attributes.js";
import { shiftDate, type Calendar } from "../../../../src/conversation/calendar.js";
import { useApiRequest, VERSION_CHANGED } from "../api/client.js";
import { publishedCpuDays } from "../forecast/analysis.js";
import { measuredSlots, slotAt } from "../pulse/analysis.js";
import { ageSlots } from "../pulse/attributes.js";
import { summarizeTramFeed } from "../tram/analysis.js";

export const labels = [...ageLabels, "男性", "女性"];
const team = import.meta.env.VITE_TEAM_PREVIEW === "true" || import.meta.env.VITE_PUBLIC_SITE === "true";

async function openSnapshot(request: ReturnType<typeof useApiRequest>, signal: AbortSignal) {
  const cameras = await request<AnalyticsResult<Location>>("locations", { locationType: "camera" }, signal);
  const sites = cameras.result.items;
  if (!["09", "17", "20"].every(id => sites.some(site => site.locationId === id))) {
    throw new Error("富山の観測地点が必要です。");
  }
  async function fetchVersion<T>(path: string, query?: Record<string, string>, abort = signal) {
    const { result, version } = await request<T>(path, query, abort);
    // Local CLI forecasts can come from an independent directory without a version.
    if (!team && path === "forecast" && !version) return result;
    if (version !== cameras.version || (team && !version)) throw new Error(VERSION_CHANGED);
    return result;
  }
  const rows = async <T,>(path: string, query?: Record<string, string>, abort = signal) =>
    (await fetchVersion<AnalyticsResult<T>>(path, query, abort)).items;
  const [index, stops, network] = await Promise.all([
    rows<PedestrianDateSummary>("pedestrian-dates"),
    rows<Location>("locations", { locationType: "tram_stop" }),
    rows<TramNetwork>("transit-network"),
  ]);
  const [venues, events, access] = await Promise.all([
    rows<Location>("locations", { locationType: "event_venue" }),
    rows<Event>("events"),
    rows<TramAccess>("location-tram-access"),
  ]);
  const available = index.filter(row => row.validLocationCount > 0).map(row => row.observedDateJst).sort();
  const latest = available.at(-1);
  if (!latest) throw new Error("有効な実測日がありません。");
  const forecast = await fetchVersion<ForecastResponse>("forecast").catch(error => {
    if (!team && /^HTTP 404|^NOT_FOUND/.test(error.message)) return { days: [] };
    throw error;
  });
  // Only published predictions. Historical re-runs must not appear as issued forecasts.
  const predictions = new Map(publishedCpuDays(forecast.days ?? []).map(day => [day.day, day]));
  const calendar: Calendar = {
    today: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date()),
    latest, observed: new Set(available), predicted: new Set(predictions.keys()),
  };
  const event = events.find(e => e.eventName.includes("スゴ技") && e.sessions.some(s => s.dateJst === "2026-06-13"));
  const session = event?.sessions.find(s => s.dateJst === "2026-06-13");
  const venue = venues.find(v => v.locationId === event?.venueLocationId);
  const festival = event && session && venue ? { event, session, venue } : undefined;

  function observations(date: string, counts: readonly PedestrianCount[]) {
    const slots = measuredSlots(counts);
    const attributes = new Map<number, ReturnType<typeof ageSlots>>();
    return {
      hasAttributes: counts.some(row => row.age30Count != null),
      observe(site: Location, hour: number, age: number | null) {
        if (age !== null && !attributes.has(age)) attributes.set(age, ageSlots(counts, date, sites, age));
        const row = slotAt(age === null ? slots : attributes.get(age)!, site, hour);
        if (row.quality === "all_zero_unannotated" || row.quality === "device_outage_notice") return null;
        return row.value;
      },
    };
  }

  // A baseline only needs counts. Cache them separately so a later map visit
  // can still load that day's weather and tram schedule.
  const measured = new Map<string, ReturnType<typeof observations>>();
  async function loadCounts(date: string, abort: AbortSignal) {
    const cached = measured.get(date);
    if (cached) return cached;
    const counts = calendar.observed.has(date)
      ? await rows<PedestrianCount>("pedestrian-counts", { dateFrom: date, dateTo: date }, abort) : [];
    abort.throwIfAborted();
    const result = observations(date, counts);
    measured.set(date, result);
    return result;
  }
  function ensureUsual(date: string, abort: AbortSignal) {
    return ensureMeasurements(comparisonDates(date), abort);
  }
  async function ensureMeasurements(dates: string[], abort: AbortSignal) {
    await Promise.all(dates.filter(key => calendar.observed.has(key)).map(key => loadCounts(key, abort)));
  }
  async function loadDay(date: string, abort: AbortSignal) {
    const period = { dateFrom: date, dateTo: date };
    const [observed, weather, departures] = await Promise.all([
      loadCounts(date, abort),
      rows<WeatherHour>("weather-hourly", period, abort),
      // The analytics snapshot materializes tram schedules only for observation dates.
      calendar.observed.has(date) ? rows<TransitHourResponse>("transit-stop-hourly", { date }, abort) : [],
    ]);
    return { ...observed, weather, feed: summarizeTramFeed(departures) };
  }
  // Keep previously visited days for follow-up questions and ranked results.
  const days = new Map<string, Awaited<ReturnType<typeof loadDay>>>();
  async function ensure(date: string, abort: AbortSignal) {
    for (const key of [date, shiftDate(date, -7)]) {
      if (days.has(key) || !(calendar.observed.has(key) || predictions.has(key))) continue;
      const day = await loadDay(key, abort);
      abort.throwIfAborted();
      days.set(key, day);
    }
  }
  await ensure(latest, signal);
  return { version: cameras.version, calendar, available, predictions, days, ensure, ensureUsual, ensureMeasurements, measured, festival, sites, stops, network: network[0], access,
    synthetic: cameras.result.dataClassification === "synthetic_fixture" };
}

export type DemoData = Awaited<ReturnType<typeof openSnapshot>>;

export function useDemoData() {
  const request = useApiRequest();
  // Renew the bearer token without replacing the data and history of an open chat.
  const current = useRef(request);
  useEffect(() => { current.current = request; }, [request]);
  const [state, set] = useState<{ data?: DemoData; error?: string }>({});
  useEffect(() => {
    const ctrl = new AbortController();
    openSnapshot((...args) => current.current(...args), ctrl.signal).then(
      data => { if (!ctrl.signal.aborted) set({ data }); },
      error => { if (!ctrl.signal.aborted) set({ error: error.message }); },
    );
    return () => ctrl.abort();
  }, []);
  return state;
}

export interface Selection {
  areaIds?: ("1" | "2")[];
  date: string;
  forecast?: boolean;
  hour: number;
  age: number | null;
  places: Location[];
}
export interface Aggregate {
  values: Map<string, number | null>;
  label: string;
  unit: string;
}

export function reading(data: DemoData, plan: Selection, site: Location, hour: number) {
  if (plan.forecast) {
    if (plan.age !== null) return null;
    const value = data.predictions.get(plan.date)?.sites.find(s => s.locationId === site.locationId)?.predictions.latest[hour];
    // Match the hourly counts on the forecast map, including in follow-up calculations.
    return value == null ? null : Math.round(value);
  }
  return (data.days.get(plan.date) ?? data.measured.get(plan.date))?.observe(site, hour, plan.age) ?? null;
}
