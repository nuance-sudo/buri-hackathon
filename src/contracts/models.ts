import type { CRS, TIMEZONE } from "./constants.js";
import type {
  CoordinatePrecision, DataClassification, DirectionBreakdownType, EventTimePrecision,
  LocationType, PedestrianQualityFlag, SchemaVariant, TransitValidityStatus, WeatherQualityFlag, WeatherTimeSemantics,
} from "./enums.js";

export type CalendarDayType = "weekday" | "weekend_holiday";

export interface Provenance {
  readonly sourceId: string;
  readonly datasetVersion: string;
  readonly domain: string;
  readonly sourceName: string;
  readonly sourceUrl: string;
  readonly licenseNote: string;
  readonly attributionText: string;
  readonly dataClassification: DataClassification;
  readonly fetchedAtJst: string;
  readonly contentSha256: string;
  readonly notes: string;
}

export interface SourcedRow {
  readonly dataClassification: DataClassification;
  readonly sourceId: string;
  readonly datasetVersion: string;
  readonly fetchedAtJst: string;
}

export interface Location extends SourcedRow {
  readonly locationId: string;
  readonly locationType: LocationType;
  readonly displayName: string;
  readonly areaId: string;
  readonly crs: typeof CRS;
  readonly longitude: number;
  readonly latitude: number;
  readonly coordinatePrecision: CoordinatePrecision;
  readonly coordinateBasisNote: string;
  readonly cameraCount: number | null;
  readonly schemaVariant: SchemaVariant | null;
  readonly supportsAttributes: boolean | null;
  readonly directionBreakdownType: DirectionBreakdownType | null;
}

export interface PedestrianCount extends SourcedRow {
  readonly locationId: string;
  readonly observedDateJst: string;
  readonly hourJst: number;
  readonly observedAtJst: string;
  readonly passingCount: number | null;
  readonly maleCount: number | null;
  readonly femaleCount: number | null;
  readonly age0Count: number | null;
  readonly age10Count: number | null;
  readonly age20Count: number | null;
  readonly age30Count: number | null;
  readonly age40Count: number | null;
  readonly age50Count: number | null;
  readonly age60Count: number | null;
  readonly age70PlusCount: number | null;
  readonly dwell30s1mCount: number | null;
  readonly dwell1m5mCount: number | null;
  readonly dwell5m15mCount: number | null;
  readonly dwell15m30mCount: number | null;
  readonly dwell30mPlusCount: number | null;
  readonly dirEastCount: number | null;
  readonly dirWestCount: number | null;
  readonly dirSouthCount: number | null;
  readonly dirNorthCount: number | null;
  readonly elevatorUpCount: number | null;
  readonly elevatorDownCount: number | null;
  readonly stairsUpCount: number | null;
  readonly stairsDownCount: number | null;
  readonly isCoreObservationHour: boolean;
  readonly qualityFlag: PedestrianQualityFlag;
  readonly noticeText: string | null;
}

export interface PedestrianProfile {
  readonly locationId: string;
  readonly calendarDayType: CalendarDayType;
  readonly dayOfWeekIso: number;
  readonly hourJst: number;
  readonly isCoreObservationHour: boolean;
  readonly averagePassingCount: number | null;
  readonly totalPassingCount: number | null;
  readonly validSampleCount: number;
  readonly missingSampleCount: number;
  readonly zeroSampleCount: number;
  readonly dataClassification: DataClassification;
}

export interface TransitHour extends SourcedRow {
  readonly stopId: string;
  readonly serviceDateJst: string;
  readonly hourJst: number;
  readonly observedAtJst: string;
  readonly scheduledDepartures: number | null;
  readonly activeServiceIds: readonly string[] | null;
  readonly routeIds: readonly string[] | null;
  readonly feedUid: string | null;
  readonly feedVersion: string | null;
  readonly feedStartDate: string | null;
  readonly feedEndDate: string | null;
  readonly validityStatus: TransitValidityStatus;
}

export interface WeatherHour extends SourcedRow {
  readonly stationId: string;
  readonly observedDateJst: string;
  readonly hourJst: number;
  readonly metricKey: string;
  readonly observedAtJst: string;
  readonly value: number | null;
  readonly rawValue: string | null;
  readonly unit: string;
  readonly timeSemantics: WeatherTimeSemantics;
  readonly qualityFlag: WeatherQualityFlag;
  readonly phenomenonAbsent: boolean | null;
  readonly homogeneityNumber: number | null;
  readonly isPrimarySource: boolean;
}

export interface EventSession {
  readonly dateJst: string;
  readonly startTimeJst: string | null;
  readonly endTimeJst: string | null;
  readonly timePrecision: EventTimePrecision;
  readonly baselineDateJst: string | null;
  readonly comparisonCameraId: string | null;
  readonly comparisonWindowStartJst: string | null;
  readonly comparisonWindowEndJst: string | null;
}

export interface Event {
  readonly eventId: string;
  readonly eventName: string;
  readonly timePrecision: EventTimePrecision;
  readonly venueLocationId: string;
  readonly nearbyCameraIds: readonly string[];
  readonly dataClassification: DataClassification;
  readonly sourceUrl: string;
  readonly sourceFetchedAtJst: string;
  readonly sourceId: string;
  readonly datasetVersion: string;
  readonly notes: string;
  readonly sessions: readonly EventSession[];
}

export interface TramAccess {
  readonly cameraLocationId: string;
  readonly stopLocationId: string;
  readonly distanceMeters: number;
  readonly estimatedWalkMinutes: number;
  readonly distanceRank: number;
  readonly dataClassification: DataClassification;
}

export interface RippleComparison {
  readonly eventId: string;
  readonly eventDateJst: string;
  readonly baselineDateJst: string;
  readonly locationId: string;
  readonly hourJst: number;
  readonly observedCount: number | null;
  readonly baselineCount: number | null;
  readonly deltaCount: number | null;
  readonly deltaRate: number | null;
  readonly weatherMatched: boolean | null;
  readonly eventPrecipMm: number | null;
  readonly baselinePrecipMm: number | null;
  readonly validHourSlot: boolean;
  readonly causalDisclaimer: string;
  readonly dataClassification: DataClassification;
}

export interface AnalyticsResult<T> {
  readonly timezone: typeof TIMEZONE;
  readonly crs: typeof CRS;
  readonly dataClassification: DataClassification | readonly DataClassification[];
  readonly provenance: readonly Provenance[];
  readonly notes: readonly string[];
  readonly items: readonly T[];
}

// DuckDB values are normalized before conversion, so the API keeps JST strings and numeric nulls.
export function camelCaseRow(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key.replace(/_([a-z0-9])/g, (_, next: string) => next.toUpperCase()), value]),
  );
}

export function serializeAnalyticsResult<T>(result: AnalyticsResult<T>): string {
  return JSON.stringify(result);
}
