import { CRS, TIMEZONE } from "../contracts/constants.js";
import { ApiError, toApiError } from "./errors.js";
import type { ErrorResponse } from "./errors.js";
import type { AnalyticsRequest, AnalyticsResponse, AnalyticsService, HealthResponse } from "./types.js";
import { locationFilter, pedestrianFilter, validateHealthQuery } from "./validation.js";

export const ANALYTICS_PATHS: readonly string[] = ["/health", "/locations", "/pedestrian-counts"];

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
    if (!ANALYTICS_PATHS.includes(path)) throw new ApiError("NOT_FOUND", "The requested path does not exist.");
    if (method !== "GET") throw new ApiError("METHOD_NOT_ALLOWED", "This path supports GET.");

    const locations = path === "/locations" ? locationFilter(query) : undefined;
    const pedestrian = path === "/pedestrian-counts" ? pedestrianFilter(query) : undefined;
    if (path === "/health") validateHealthQuery(query);
    const { version, repository } = await service.provider.getRepository();
    const result = locations ? await repository.listLocations(locations)
      : pedestrian ? await repository.getPedestrianCounts(pedestrian)
        : {
          status: "ok", snapshotVersion: version, sourceMode: service.sourceMode, timezone: TIMEZONE, crs: CRS,
        } satisfies HealthResponse;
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
