import { isJstTimestamp } from "./dates.js";
import { DataClassification } from "./enums.js";

type TramCoordinates = readonly (readonly [number, number])[];

export interface TramTrackSegment {
  readonly segmentId: string;
  readonly section: string;
  readonly fromStopId: string;
  readonly toStopId: string;
  readonly frequencyStopIds: readonly string[];
  readonly coordinates: TramCoordinates;
}

export interface TramRouteLine {
  readonly routeLineId: string;
  readonly group: string;
  readonly label: string;
  readonly color: string;
  readonly offsetPx: number;
  readonly representativeStopId: string;
  readonly requireActiveStopId?: string;
  readonly coordinates: TramCoordinates;
}

export interface TramNetwork {
  readonly networkId: string;
  readonly dataClassification: DataClassification;
  readonly sourceId: string;
  readonly datasetVersion: string;
  readonly fetchedAtJst: string;
  readonly sourceName: string;
  readonly sourceUrl: string;
  readonly licenseNote: string;
  readonly attributionText: string;
  readonly representativeStopId: string;
  readonly loopRepresentativeStopId?: string;
  readonly majorStopIds: readonly string[];
  readonly segments: readonly TramTrackSegment[];
  readonly routes: readonly TramRouteLine[];
}

function requireValid(condition: unknown, field: string): asserts condition {
  if (!condition) throw new Error(`Invalid tram network ${field}`);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function textFields(value: Record<string, unknown>, fields: readonly string[]) {
  for (const field of fields) requireValid(nonEmpty(value[field]), field);
}

function identifiers(value: unknown): boolean {
  return Array.isArray(value) && value.every(nonEmpty) && new Set(value).size === value.length;
}

function isSourceUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

function validateCoordinates(value: unknown) {
  requireValid(Array.isArray(value) && value.length >= 2 && value.every((point) =>
    Array.isArray(point) && point.length === 2 && Number.isFinite(point[0]) && Math.abs(point[0]) <= 180 &&
    Number.isFinite(point[1]) && Math.abs(point[1]) <= 90), "coordinates");
}

export function validateTramNetwork(value: unknown,
  expectedClassification?: DataClassification | readonly DataClassification[]): TramNetwork {
  requireValid(record(value), "object");
  textFields(value, ["networkId", "sourceId", "datasetVersion", "sourceName", "sourceUrl", "licenseNote",
    "attributionText", "representativeStopId"]);
  requireValid(isSourceUrl(String(value.sourceUrl)), "sourceUrl");
  requireValid(isJstTimestamp(value.fetchedAtJst), "fetchedAtJst");
  const classification = Object.values(DataClassification).find((item) => item === value.dataClassification);
  const expected = Array.isArray(expectedClassification) ? expectedClassification : [expectedClassification];
  requireValid(classification && (expectedClassification === undefined || expected.includes(classification)), "dataClassification");
  requireValid(value.loopRepresentativeStopId === undefined || nonEmpty(value.loopRepresentativeStopId), "loopRepresentativeStopId");
  requireValid(identifiers(value.majorStopIds), "majorStopIds");
  requireValid(Array.isArray(value.segments) && value.segments.length > 0, "segments");
  const segmentIds = new Set<unknown>();
  for (const segment of value.segments) {
    requireValid(record(segment), "segment");
    textFields(segment, ["segmentId", "section", "fromStopId", "toStopId"]);
    requireValid(!segmentIds.has(segment.segmentId), "duplicate segmentId");
    segmentIds.add(segment.segmentId);
    requireValid(Array.isArray(segment.frequencyStopIds) && segment.frequencyStopIds.length > 0 &&
      identifiers(segment.frequencyStopIds), "frequencyStopIds");
    validateCoordinates(segment.coordinates);
  }
  requireValid(Array.isArray(value.routes) && value.routes.length > 0, "routes");
  const routeIds = new Set<unknown>();
  for (const route of value.routes) {
    requireValid(record(route), "route");
    textFields(route, ["routeLineId", "group", "label", "representativeStopId"]);
    requireValid(!routeIds.has(route.routeLineId), "duplicate routeLineId");
    routeIds.add(route.routeLineId);
    requireValid(typeof route.color === "string" && /^#[0-9a-f]{6}$/i.test(route.color), "color");
    requireValid(Number.isFinite(route.offsetPx), "offsetPx");
    requireValid(route.requireActiveStopId === undefined || nonEmpty(route.requireActiveStopId), "requireActiveStopId");
    validateCoordinates(route.coordinates);
  }
  return value as unknown as TramNetwork;
}
