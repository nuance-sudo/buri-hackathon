import type { DataClassification, LocationType } from "../contracts/enums.js";
import type {
  AnalyticsResult, CalendarDayType, Event, Location, LocationContextResult, MeshProfileItem,
  PedestrianCount, PedestrianDateSummary, PedestrianMapDay, PedestrianProfile, Provenance,
  RippleComparison, TransitHour, TramAccess, TramNetwork, WeatherHour,
} from "../contracts/models.js";
import type { columnMetadata } from "../contracts/schemas.js";
import type { Row } from "./storage.js";

export interface DateRange {
  dateFrom?: string;
  dateTo?: string;
}
export interface LocationFilter { locationType?: LocationType; areaId?: string }
export interface ProfileFilter { locationId?: string; coreHoursOnly?: boolean; calendarDayType?: CalendarDayType }
export interface PedestrianDateFilter extends DateRange { locationId?: string }
export interface PedestrianFilter extends PedestrianDateFilter, ProfileFilter { hourJst?: number }
export interface ContextFilter { locationId?: string; radiusM?: 250 | 500 }
export interface MeshFilter {
  statReferenceDate?: string;
  minLon?: number;
  maxLon?: number;
  minLat?: number;
  maxLat?: number;
}
export interface WeatherFilter extends DateRange { stationId?: string; includeAuxiliary?: boolean }
export interface AccessFilter { cameraLocationId?: string; maxDistanceMeters?: number }
export interface RippleFilter { requireWeatherMatch?: boolean }

export interface AnalyticsRepository {
  describeTables(): Promise<TableDescriptions>;
  getProvenance(): Promise<Provenance[]>;
  listLocations(filter?: LocationFilter): Promise<AnalyticsResult<Location>>;
  getPedestrianCounts(filter?: PedestrianFilter): Promise<AnalyticsResult<PedestrianCount>>;
  getPedestrianMapMonth(month: string): Promise<AnalyticsResult<PedestrianMapDay>>;
  getPedestrianHourlyProfile(filter?: ProfileFilter): Promise<AnalyticsResult<PedestrianProfile>>;
  listPedestrianDates(filter?: PedestrianDateFilter): Promise<AnalyticsResult<PedestrianDateSummary>>;
  getLocationContext(filter?: ContextFilter): Promise<LocationContextResult>;
  getMeshProfiles(filter?: MeshFilter): Promise<AnalyticsResult<MeshProfileItem>>;
  getTramNetwork(): Promise<AnalyticsResult<TramNetwork>>;
  getTransitStopHourly(targetDateJst: string, stopId?: string): Promise<AnalyticsResult<TransitHour>>;
  getWeatherHourly(filter?: WeatherFilter): Promise<AnalyticsResult<WeatherHour>>;
  listEvents(filter?: DateRange): Promise<AnalyticsResult<Event>>;
  getLocationTramAccess(filter?: AccessFilter): Promise<AnalyticsResult<TramAccess>>;
  getRippleComparison(eventId: string, filter?: RippleFilter): Promise<AnalyticsResult<RippleComparison>>;
}

export interface GenerationMetadata {
  source_format: string;
  primary_weather_source_id: string;
  primary_weather_station_id: string;
  transit_target_dates: string[];
  transit_catalog_source_id: string;
  calendar_source_id: string;
  transit_feeds: { uid: string; start: string; end: string; agency_names: string[]; route_types: number[] }[];
  duckdb_version?: string;
}

export interface SnapshotMetadata {
  format: string;
  schema_version: string;
  timezone: string;
  crs: string;
  data_classification: DataClassification | readonly DataClassification[];
  notes: string[];
  generation: GenerationMetadata;
}

export interface TableDeclaration {
  layer: string;
  primary_key: readonly string[];
  columns: ReturnType<typeof columnMetadata>[];
  row_count: number;
  files: Record<string, string>;
  delta?: { version: number; schemaString: string };
}
export interface ParquetNode {
  name: string;
  type: string | null;
  repetition_type: string | null;
  num_children: number | null;
  converted_type: string | null;
  logical_type: string | null;
}
export type PartDescription = {
  columns: { column_name: string; column_type: string }[];
  parquet_schema: ParquetNode[];
  row_count: number;
  sha256: string;
} | { error: string };

export type TableDescriptions = Record<string, {
  declared?: TableDeclaration;
  parts: Record<string, PartDescription>;
}>;

export interface SnapshotManifest extends SnapshotMetadata {
  files?: Record<string, string>;
  tables: Record<string, TableDeclaration>;
}

export interface InspectableSnapshot extends AnalyticsRepository {
  readonly snapshotMetadata: SnapshotMetadata;
  readTable(name: string): Promise<Row[]>;
}
