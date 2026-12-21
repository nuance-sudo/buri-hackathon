import { CRS, TIMEZONE } from "../contracts/constants.js";
import { isIsoDate } from "../contracts/dates.js";
import type { MapBootstrap } from "../contracts/map-bootstrap.js";
import { ApiError, toApiError } from "./errors.js";
import type { ErrorResponse } from "./errors.js";
import type { AnalyticsRequest, AnalyticsResponse, AnalyticsService, HealthResponse } from "./types.js";
import type { AnalyticsResult, TransitHourResponse } from "../contracts/models.js";
import { accessFilter, contextFilter, eventFilter, locationFilter, meshFilter, pedestrianDateFilter, pedestrianFilter, pedestrianMonth, profileFilter, transitStopFilter, validateEmptyQuery, weatherFilter } from "./validation.js";

import type { AnalyticsRepository } from "../adapters/ports.js";

async function departures(repo: AnalyticsRepository, date: string, stopId?: string): Promise<AnalyticsResult<TransitHourResponse>> {
  const result = await repo.getTransitStopHourly(date, stopId);
  return { ...result, items: result.items.map((item) => ({
    ...item, validityStatus: item.validityStatus === "valid" ? "valid" : "outside_feed_validity",
  })) };
}

async function mapBootstrap(repo: AnalyticsRepository, forecast: MapBootstrap["forecast"]): Promise<MapBootstrap> {
  const dates = await repo.listPedestrianDates();
  const date = dates.items.filter(day => day.validLocationCount > 0).map(day => day.observedDateJst).sort().at(-1);
  if (!date) throw new ApiError("SNAPSHOT_UNAVAILABLE", "No observed day is available.");
  if (!isIsoDate(date)) throw new ApiError("SNAPSHOT_INTEGRITY_ERROR", "Invalid observation date.");
  const period = { dateFrom: date, dateTo: date };
  // The DuckDB adapter uses a single queue. Stop at the first failed read.
  return {
    date, dates, forecast,
    locations: await repo.listLocations(),
    network: await repo.getTramNetwork(),
    counts: await repo.getPedestrianCounts(period),
    weather: await repo.getWeatherHourly(period),
    departures: await departures(repo, date),
  };
}

type Read = (repository: AnalyticsRepository) => Promise<unknown>;
const routes: Record<string, (query: URLSearchParams) => Read> = {
  "/locations": (query) => { const filter = locationFilter(query); return (repo) => repo.listLocations(filter); },
  "/pedestrian-counts": (query) => {
    if (query.has("month")) {
      const month = pedestrianMonth(query);
      return (repo) => repo.getPedestrianMapMonth(month);
    }
    const filter = pedestrianFilter(query);
    return (repo) => repo.getPedestrianCounts(filter);
  },
  "/pedestrian-profiles": (query) => { const filter = profileFilter(query); return (repo) => repo.getPedestrianHourlyProfile(filter); },
  "/pedestrian-dates": (query) => { const filter = pedestrianDateFilter(query); return (repo) => repo.listPedestrianDates(filter); },
  "/weather-hourly": (query) => { const filter = weatherFilter(query); return (repo) => repo.getWeatherHourly(filter); },
  "/events": (query) => { const filter = eventFilter(query); return (repo) => repo.listEvents(filter); },
  "/location-context": (query) => { const filter = contextFilter(query); return (repo) => repo.getLocationContext(filter); },
  "/transit-stop-hourly": (query) => {
    const { date, stopId } = transitStopFilter(query);
    return (repo) => departures(repo, date, stopId);
  },
  "/location-tram-access": (query) => { const filter = accessFilter(query); return (repo) => repo.getLocationTramAccess(filter); },
  "/transit-network": (query) => { validateEmptyQuery(query); return (repo) => repo.getTramNetwork(); },
  "/mesh-profiles": (query) => { const filter = meshFilter(query); return (repo) => repo.getMeshProfiles(filter); },
};
export const ANALYTICS_PATHS: readonly string[] = ["/health", ...Object.keys(routes)];

export async function handleAnalyticsRequest(
  request: AnalyticsRequest, service: AnalyticsService,
): Promise<AnalyticsResponse> {
  const { method, path, query, requestId } = request;
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  if (service.allowedOrigin) {
    headers["access-control-allow-origin"] = service.allowedOrigin;
    headers["access-control-expose-headers"] = "x-snapshot-version";
  }

  try {
    const forecast = (path === "/forecast" || path === "/map-bootstrap") && service.getForecast;
    if (!forecast && !ANALYTICS_PATHS.includes(path)) throw new ApiError("NOT_FOUND", "The requested path does not exist.");
    if (method !== "GET") throw new ApiError("METHOD_NOT_ALLOWED", "This path supports GET.");

    const read = routes[path]?.(query);
    if (!read) validateEmptyQuery(query);
    const { version, repository } = await service.provider.getRepository();
    let result: unknown;
    if (forecast) {
      const data = await forecast();
      result = path === "/map-bootstrap" ? await mapBootstrap(repository, data) : data;
    } else {
      result = read ? await read(repository) : {
        status: "ok", snapshotVersion: version, sourceMode: service.sourceMode, timezone: TIMEZONE, crs: CRS,
      } satisfies HealthResponse;
    }
    const body = JSON.stringify(result);
    return { statusCode: 200, headers: { ...headers, "x-snapshot-version": version }, body };
  } catch (cause) {
    const error = toApiError(cause);
    if (error.statusCode >= 500) service.logError?.(cause, requestId);
    if (error.code === "METHOD_NOT_ALLOWED") headers.allow = "GET";
    const payload: ErrorResponse = {
      error: { code: error.code, message: error.message, details: error.details },
      requestId,
    };
    return { statusCode: error.statusCode, headers, body: JSON.stringify(payload) };
  }
}
