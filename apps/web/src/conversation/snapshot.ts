import { shareRead } from "./shared-read.js";
import { useEffect, useRef, useState } from "react";
import type { AnalyticsResult, Event, Location, PedestrianCount, PedestrianDateSummary,
  TramAccess, TramNetwork, TransitHourResponse, WeatherHour } from "../../../../src/contracts/models.js";
import type { MapBootstrap } from "../../../../src/contracts/map-bootstrap.js";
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

const festivalDate = "2026-06-13";

function findFestival(events: readonly Event[], venues: readonly Location[]) {
  const event = events.find(e => e.eventName.includes("スゴ技") && e.sessions.some(s => s.dateJst === festivalDate));
  const session = event?.sessions.find(s => s.dateJst === festivalDate);
  const venue = venues.find(v => v.locationId === event?.venueLocationId);
  return event && session && venue ? { event, session, venue } : undefined;
}

export async function openSnapshot(request: ReturnType<typeof useApiRequest>, signal: AbortSignal,
  bundled = import.meta.env.VITE_MAP_BOOTSTRAP === "true") {
  const initial = bundled ? await request<MapBootstrap>("map-bootstrap", undefined, signal) : undefined;
  const { result: locations, version } = initial
    ? { result: initial.result.locations, version: initial.version }
    : await request<AnalyticsResult<Location>>("locations", undefined, signal);
  if ((team || initial) && !version) throw new Error(VERSION_CHANGED);
  const sites = locations.items.filter(site => site.locationType === "camera");
  const stops = locations.items.filter(site => site.locationType === "tram_stop");
  const venues = locations.items.filter(site => site.locationType === "event_venue");
  if (!["09", "17", "20"].every(id => sites.some(site => site.locationId === id))) {
    throw new Error("富山の観測地点が必要です。");
  }
  async function fetchVersion<T>(path: string, query?: Record<string, string>, abort = signal) {
    const response = await request<T>(path, query, abort);
    abort.throwIfAborted();
    // Local CLI forecasts can come from an independent directory without a version.
    if (!team && path === "forecast" && !response.version) return response.result;
    if (response.version !== version) throw new Error(VERSION_CHANGED);
    return response.result;
  }
  const rows = async <T,>(path: string, query?: Record<string, string>, abort = signal) =>
    (await fetchVersion<AnalyticsResult<T>>(path, query, abort)).items;
  let forecastFailed = false;
  function recoverForecast(error: unknown) {
    signal.throwIfAborted();
    if (!(error instanceof Error) || error.message === VERSION_CHANGED || error.name === "AbortError" ||
        ("status" in error && (error.status === 401 || error.status === 403))) throw error;
    forecastFailed = true;
    return { days: [] };
  }
  const [index, network, forecast] = initial
    ? [initial.result.dates.items, initial.result.network.items, initial.result.forecast] as const
    : await Promise.all([
        rows<PedestrianDateSummary>("pedestrian-dates"),
        rows<TramNetwork>("transit-network"),
        fetchVersion<ForecastResponse>("forecast").catch(error => {
          if (!team && /^HTTP 404|^NOT_FOUND/.test(error.message)) return { days: [] };
          return recoverForecast(error);
        }),
      ]);
  const available = index.filter(row => row.validLocationCount > 0).map(row => row.observedDateJst).sort();
  const latest = available.at(-1);
  if (!latest) throw new Error("有効な実測日がありません。");
  if (initial && initial.result.date !== latest) throw new Error(VERSION_CHANGED);
  // Only published predictions. Historical re-runs must not appear as issued forecasts.
  if (!Array.isArray(forecast?.days)) forecastFailed = true;
  const predictions = new Map(publishedCpuDays(Array.isArray(forecast?.days) ? forecast.days : []).map(day => [day.day, day]));
  const calendar: Calendar = {
    today: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date()),
    latest, observed: new Set(available), predicted: new Set(predictions.keys()),
  };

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
  const loadCounts = shareRead(async (date, abort) => {
    const cached = measured.get(date);
    if (cached) return cached;
    const counts = calendar.observed.has(date)
      ? await rows<PedestrianCount>("pedestrian-counts", { dateFrom: date, dateTo: date }, abort) : [];
    abort.throwIfAborted();
    const result = observations(date, counts);
    measured.set(date, result);
    return result;
  });
  function ensureUsual(date: string, abort: AbortSignal) {
    return ensureMeasurements(comparisonDates(date), abort);
  }
  async function ensureMeasurements(dates: string[], abort: AbortSignal) {
    const missing = [...new Set(dates)].filter(key => calendar.observed.has(key) && !measured.has(key));
    for (let i = 0; i < missing.length; i += 3) {
      abort.throwIfAborted();
      await Promise.all(missing.slice(i, i + 3).map(key => loadCounts(key, abort)));
    }
  }

  // Empty arrays are valid results. Only the absence of a cache entry means "not loaded".
  const weatherByDate = new Map<string, readonly WeatherHour[]>();
  const loadWeather = shareRead(async (date, abort) => {
    const cached = weatherByDate.get(date);
    if (cached) return cached;
    const weather = await rows<WeatherHour>("weather-hourly", { dateFrom: date, dateTo: date }, abort);
    abort.throwIfAborted();
    weatherByDate.set(date, weather);
    return weather;
  });
  let access: readonly TramAccess[] | undefined;
  const readAccess = shareRead(async (_, abort) => {
    if (access) return;
    const items = await rows<TramAccess>("location-tram-access", undefined, abort);
    abort.throwIfAborted();
    access = items;
  });
  const ensureAccess = (abort: AbortSignal) => readAccess("access", abort);
  async function ensurePrior(date: string, withWeather: boolean, abort: AbortSignal) {
    const prior = shiftDate(date, -7);
    if (!calendar.observed.has(prior)) return;
    await Promise.all([loadCounts(prior, abort), withWeather && loadWeather(prior, abort)]);
  }
  async function loadDay(date: string, abort: AbortSignal) {
    const [observed, weather, departures] = await Promise.all([
      loadCounts(date, abort),
      loadWeather(date, abort),
      // The analytics snapshot materializes tram schedules only for observation dates.
      calendar.observed.has(date) ? rows<TransitHourResponse>("transit-stop-hourly", { date }, abort) : [],
    ]);
    return { ...observed, weather, feed: summarizeTramFeed(departures) };
  }
  const days = new Map<string, Awaited<ReturnType<typeof loadDay>>>();
  if (initial) {
    const { counts, weather, departures } = initial.result;
    const observed = observations(latest, counts.items);
    measured.set(latest, observed);
    weatherByDate.set(latest, weather.items);
    days.set(latest, { ...observed, weather: weather.items, feed: summarizeTramFeed(departures.items) });
  }
  // A forecast-only bootstrap has no observations, tram schedule or weather for today.
  // Keep this entry distinct so a subsequent explicit visit can load the weather.
  let previewDay: ReturnType<typeof days.get>;
  let events: readonly Event[] | undefined;
  let festival: ReturnType<typeof findFestival>;
  const ensure = shareRead(async (date, abort) => {
    if (!calendar.observed.has(date) && !predictions.has(date)) return;
    if (date === festivalDate && !events) {
      const items = await rows<Event>("events", undefined, abort);
      abort.throwIfAborted();
      events = items;
      festival = findFestival(events, venues);
    }
    if (days.has(date) && days.get(date) !== previewDay) return;
    const day = await loadDay(date, abort);
    abort.throwIfAborted();
    days.set(date, day);
  });
  await ensure(latest, signal);
  signal.throwIfAborted();
  const { today } = calendar;
  let initialPeriod = { date: latest, forecast: false };
  const prediction = predictions.get(today);
  if ((team || bundled) && prediction?.sites.some(row =>
    sites.some(site => site.locationId === row.locationId) && row.predictions.latest.some(Number.isFinite))) {
    if (initial && !calendar.observed.has(today)) {
      previewDay = { ...observations(today, []), weather: [], feed: summarizeTramFeed([]) };
      days.set(today, previewDay);
    } else {
      await ensure(today, signal).catch(recoverForecast);
    }
    signal.throwIfAborted();
    if (days.has(today)) initialPeriod = { date: today, forecast: true };
  }
  return { version, calendar, initialPeriod, forecastFailed, available, predictions, days, ensure, ensureUsual, ensureMeasurements,
    measured, ensurePrior, loadWeather, weatherByDate, ensureAccess, sites, stops, network: network[0],
    get festival() { return festival; }, get access() { return access ?? []; },
    synthetic: locations.dataClassification === "synthetic_fixture" };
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
