import type { AccessFilter, ContextFilter, DateRange, LocationFilter, MeshFilter, PedestrianDateFilter, PedestrianFilter, ProfileFilter, WeatherFilter } from "../adapters/ports.js";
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

export function validateEmptyQuery(query: URLSearchParams): void {
  validateFields(query, []);
}

export function transitStopFilter(query: URLSearchParams) {
  validateFields(query, ["date", "stopId"]);
  const target = date(query, "date");
  if (!target) invalid("date", "A calendar date is required.");
  return { date: target, stopId: nonEmpty(query, "stopId") };
}

export function accessFilter(query: URLSearchParams): AccessFilter {
  validateFields(query, ["cameraLocationId", "maxDistanceMeters"]);
  const cameraLocationId = nonEmpty(query, "cameraLocationId");
  const raw = nonEmpty(query, "maxDistanceMeters");
  if (raw === undefined) return { cameraLocationId };
  const maxDistanceMeters = Number(raw);
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) ||
      !Number.isFinite(maxDistanceMeters) || maxDistanceMeters < 0) {
    invalid("maxDistanceMeters", "Expected a finite non-negative number.");
  }
  return { cameraLocationId, maxDistanceMeters };
}

export function pedestrianMonth(query: URLSearchParams): string {
  validateFields(query, ["month"]);
  const month = query.get("month");
  if (month === null) invalid("month", "A YYYY-MM month is required.");
  if (!/^\d{4}-\d{2}$/.test(month) || !isIsoDate(`${month}-01`)) invalid("month", "Expected a valid YYYY-MM month.");
  return month;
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
  const range = dateRange(query);
  const hour = query.get("hourJst");
  if (hour !== null && !/^(?:[0-9]|1[0-9]|2[0-3])$/.test(hour)) invalid("hourJst", "Expected an integer from 0 to 23.");
  return { locationId, ...range, hourJst: hour === null ? undefined : Number(hour), coreHoursOnly: flag(query, "coreHoursOnly") };
}

function flag(query: URLSearchParams, field: string): boolean | undefined {
  const value = query.get(field);
  if (value === null) return undefined;
  if (value !== "true" && value !== "false") invalid(field, "Expected true or false.");
  return value === "true";
}

function dateRange(query: URLSearchParams): DateRange {
  const dateFrom = date(query, "dateFrom");
  const dateTo = date(query, "dateTo");
  if (dateFrom && dateTo && dateFrom > dateTo) invalid("dateTo", "Must be on or after dateFrom.");
  return { dateFrom, dateTo };
}

export function profileFilter(query: URLSearchParams): ProfileFilter {
  validateFields(query, ["locationId", "calendarDayType", "coreHoursOnly"]);
  const calendarDayType = query.get("calendarDayType") ?? undefined;
  if (calendarDayType !== undefined && calendarDayType !== "weekday" && calendarDayType !== "weekend_holiday") {
    invalid("calendarDayType", "Expected weekday or weekend_holiday.");
  }
  return { locationId: nonEmpty(query, "locationId"), calendarDayType, coreHoursOnly: flag(query, "coreHoursOnly") };
}

export function pedestrianDateFilter(query: URLSearchParams): PedestrianDateFilter {
  validateFields(query, ["locationId", "dateFrom", "dateTo"]);
  return { locationId: nonEmpty(query, "locationId"), ...dateRange(query) };
}

export function weatherFilter(query: URLSearchParams): WeatherFilter {
  validateFields(query, ["dateFrom", "dateTo", "stationId", "includeAuxiliary"]);
  return { ...dateRange(query), stationId: nonEmpty(query, "stationId"), includeAuxiliary: flag(query, "includeAuxiliary") };
}

export function eventFilter(query: URLSearchParams): DateRange {
  validateFields(query, ["dateFrom", "dateTo"]);
  return dateRange(query);
}

export function contextFilter(query: URLSearchParams): ContextFilter {
  validateFields(query, ["locationId", "radiusM"]);
  const radius = query.get("radiusM");
  if (radius !== null && radius !== "250" && radius !== "500") invalid("radiusM", "Expected 250 or 500.");
  return { locationId: nonEmpty(query, "locationId"), radiusM: radius === "250" ? 250 : radius === "500" ? 500 : undefined };
}

function coordinate(query: URLSearchParams, field: string, max: number): number | undefined {
  const value = query.get(field);
  if (value === null) return undefined;
  if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) || Math.abs(Number(value)) > max) {
    invalid(field, `Expected a number from ${-max} to ${max}.`);
  }
  return Number(value);
}

export function meshFilter(query: URLSearchParams): MeshFilter {
  validateFields(query, ["statReferenceDate", "minLon", "maxLon", "minLat", "maxLat"]);
  const minLon = coordinate(query, "minLon", 180);
  const maxLon = coordinate(query, "maxLon", 180);
  const minLat = coordinate(query, "minLat", 90);
  const maxLat = coordinate(query, "maxLat", 90);
  if (minLon !== undefined && maxLon !== undefined && minLon > maxLon) invalid("maxLon", "Must be at least minLon.");
  if (minLat !== undefined && maxLat !== undefined && minLat > maxLat) invalid("maxLat", "Must be at least minLat.");
  return { statReferenceDate: date(query, "statReferenceDate"), minLon, maxLon, minLat, maxLat };
}
