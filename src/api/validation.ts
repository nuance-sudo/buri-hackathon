import type { LocationFilter, PedestrianFilter } from "../adapters/ports.js";
import { isIsoDate } from "../contracts/dates.js";
import { LocationType } from "../contracts/enums.js";
import { ApiError } from "./errors.js";

function invalid(field: string, reason: string): never {
  throw new ApiError("INVALID_QUERY_PARAMETER", "Invalid query parameter.", [{ field, reason }]);
}

function validateFields(query: URLSearchParams, allowed: readonly string[]): void {
  const seen = new Set<string>();
  for (const [field] of query) {
    if (!allowed.includes(field)) invalid(field, "Unknown parameter.");
    if (seen.has(field)) invalid(field, "Parameter must occur only once.");
    seen.add(field);
  }
}

function nonEmpty(query: URLSearchParams, field: string): string | undefined {
  const value = query.get(field);
  if (value === null) return undefined;
  if (!value.trim()) invalid(field, "Expected a non-empty string.");
  return value;
}

function date(query: URLSearchParams, field: string): string | undefined {
  const value = query.get(field);
  if (value === null) return undefined;
  if (!isIsoDate(value)) invalid(field, "Expected a valid YYYY-MM-DD calendar date.");
  return value;
}

export function validateHealthQuery(query: URLSearchParams): void {
  validateFields(query, []);
}

export function locationFilter(query: URLSearchParams): LocationFilter {
  validateFields(query, ["locationType", "areaId"]);
  const type = query.get("locationType");
  const locationType = Object.values(LocationType).find((member) => member === type);
  if (type !== null && !locationType) invalid("locationType", "Expected a supported location type.");
  return { locationType, areaId: nonEmpty(query, "areaId") };
}

export function pedestrianFilter(query: URLSearchParams): PedestrianFilter {
  validateFields(query, ["locationId", "dateFrom", "dateTo", "hourJst", "coreHoursOnly"]);
  const locationId = nonEmpty(query, "locationId");
  const dateFrom = date(query, "dateFrom");
  const dateTo = date(query, "dateTo");
  if (dateFrom && dateTo && dateFrom > dateTo) invalid("dateTo", "Must be on or after dateFrom.");
  const hour = query.get("hourJst");
  if (hour !== null && !/^(?:[0-9]|1[0-9]|2[0-3])$/.test(hour)) invalid("hourJst", "Expected an integer from 0 to 23.");
  const coreHours = query.get("coreHoursOnly");
  if (coreHours !== null && coreHours !== "true" && coreHours !== "false") {
    invalid("coreHoursOnly", "Expected true or false.");
  }
  return { locationId, dateFrom, dateTo, hourJst: hour === null ? undefined : Number(hour),
    coreHoursOnly: coreHours === null ? undefined : coreHours === "true" };
}
