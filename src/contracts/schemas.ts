import { CORE_HOURS, CRS, GOVERNANCE_NOTES, SCHEMA_VERSION, TIMEZONE } from "./constants.js";
import {
  CoordinatePrecision, DataClassification, DirectionBreakdownType, EventTimePrecision,
  LocationType, PedestrianQualityFlag, SchemaVariant, TransitValidityStatus,
  WeatherQualityFlag, WeatherTimeSemantics,
} from "./enums.js";

export const TYPE_MAPPINGS = {
  string: { tsType: "string", duckdb: "VARCHAR", parquet: "BYTE_ARRAY (UTF8)", spark: "string", jsonType: "string" },
  integer: { tsType: "number", duckdb: "INTEGER", parquet: "INT32", spark: "integer", jsonType: "integer" },
  long: { tsType: "number", duckdb: "BIGINT", parquet: "INT64", spark: "long", jsonType: "integer" },
  double: { tsType: "number", duckdb: "DOUBLE", parquet: "DOUBLE", spark: "double", jsonType: "number" },
  boolean: { tsType: "boolean", duckdb: "BOOLEAN", parquet: "BOOLEAN", spark: "boolean", jsonType: "boolean" },
  date: { tsType: "string", duckdb: "DATE", parquet: "INT32 (DATE)", spark: "date", jsonType: "string", jsonFormat: "date" },
  timestamp_jst: {
    tsType: "string", duckdb: "TIMESTAMP WITH TIME ZONE", parquet: "INT64 (TIMESTAMP_MICROS, UTC)",
    spark: "timestamp", jsonType: "string", jsonFormat: "date-time",
  },
  time_jst: {
    tsType: "string", duckdb: "VARCHAR", parquet: "BYTE_ARRAY (UTF8)", spark: "string", jsonType: "string", jsonFormat: "time",
  },
  string_list: { tsType: "string[]", duckdb: "VARCHAR[]", parquet: "LIST<BYTE_ARRAY (UTF8)>", spark: "array<string>", jsonType: "array" },
} as const;

export type LogicalType = keyof typeof TYPE_MAPPINGS;
interface Constraints {
  nullable?: boolean;
  enum?: Readonly<Record<string, string | number>>;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  constant?: string;
}
export interface Column extends Constraints {
  name: string;
  description: string;
  logicalType: LogicalType;
  nullable: boolean;
}
export interface TableContract {
  name: string;
  layer: "bronze" | "silver" | "gold";
  primaryKey: readonly string[];
  columns: readonly Column[];
  classificationRule: string;
  allowedClassifications: readonly DataClassification[];
}

export function column(name: string, description: string, logicalType: LogicalType = "string",
                constraints: Constraints = {}): Column {
  return { name, description, logicalType, nullable: false, ...constraints };
}

function tableContract(name: string, layer: TableContract["layer"], primaryKey: readonly string[],
                       columns: readonly Column[], classificationRule: string,
                       allowedClassifications: readonly DataClassification[] = []): TableContract {
  return { name, layer, primaryKey, columns, classificationRule, allowedClassifications };
}

function silver(name: string, key: string[], columns: Column[], rule: string, allowed?: DataClassification[]) {
  return tableContract(name, "silver", key, columns, rule, allowed);
}

function gold(name: string, key: string[], columns: Column[], rule: string, allowed?: DataClassification[]) {
  return tableContract(name, "gold", key, columns, rule, allowed);
}

export function columnMetadata(column: Column) {
  const mapping = TYPE_MAPPINGS[column.logicalType];
  return {
    name: column.name, logical_type: column.logicalType, duckdb_type: mapping.duckdb,
    parquet_physical_type: mapping.parquet, fabric_spark_type: mapping.spark,
    nullable: column.nullable, description: column.description,
  };
}

function columnJsonSchema(column: Column) {
  const mapping = TYPE_MAPPINGS[column.logicalType];
  const schema: Record<string, unknown> = { type: mapping.jsonType, description: column.description };
  if ("jsonFormat" in mapping && column.logicalType !== "time_jst") schema.format = mapping.jsonFormat;
  if (column.logicalType === "timestamp_jst") schema.pattern = String.raw`\+09:00$`;
  if (column.logicalType === "time_jst") schema.pattern = "^(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$";
  if (column.logicalType === "string_list") schema.items = { type: "string" };
  if (column.pattern !== undefined) schema.pattern = column.pattern;
  if (column.enum) schema.enum = Object.values(column.enum);
  if (column.minimum !== undefined) schema.minimum = column.minimum;
  if (column.maximum !== undefined) schema.maximum = column.maximum;
  if (column.constant !== undefined) schema.const = column.constant;
  return column.nullable ? { anyOf: [schema, { type: "null" }] } : schema;
}

export function jsonSchema(input: string | TableContract) {
  const table = typeof input === "string" ? getContract(input) : input;
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: table.name,
    type: "object",
    properties: Object.fromEntries(table.columns.map((column) => [column.name, columnJsonSchema(column)])),
    required: table.columns.map((column) => column.name),
    additionalProperties: false,
    "x-primary-key": [...table.primaryKey],
    "x-schema-version": SCHEMA_VERSION,
    "x-timezone": TIMEZONE,
    "x-crs": CRS,
    "x-layer": table.layer,
    "x-data-classification-rule": table.classificationRule,
    "x-allowed-classifications": table.allowedClassifications,
    "x-core-hours": CORE_HOURS,
    "x-governance-notes": GOVERNANCE_NOTES,
    ...(table.name === "fact_pedestrian_hourly" ? { "x-pedestrian-labels": PEDESTRIAN_LABELS } : {}),
  };
}

export function sparkSchema(input: string | TableContract) {
  const table = typeof input === "string" ? getContract(input) : input;
  return {
    type: "struct",
    fields: table.columns.map((column) => {
      const sparkType = TYPE_MAPPINGS[column.logicalType].spark;
      return {
        name: column.name,
        type: sparkType === "array<string>"
          ? { type: "array", elementType: "string", containsNull: false }
          : sparkType,
        nullable: column.nullable,
        metadata: {},
      };
    }),
  };
}

function getContract(tableName: string): TableContract {
  if (tableName === BRONZE_RECEIPT.name) return BRONZE_RECEIPT;
  if (!Object.hasOwn(TABLES, tableName)) throw new Error(`Unknown table: ${tableName}`);
  return TABLES[tableName];
}

const SOURCE_ID = column("source_id", "Stable source identifier");
const DATASET_VERSION = column("dataset_version", "Immutable source dataset version");
const FETCHED = column("fetched_at_jst", "Source acquisition timestamp in JST", "timestamp_jst");
const CLASSIFICATION = column("data_classification", "How the underlying data was produced", undefined, { enum: DataClassification });
const CRS_COLUMN = column("crs", "Horizontal coordinate reference system", undefined, { constant: CRS });
const HOUR = column("hour_jst", "Start hour of the JST slot", "integer", { minimum: 0, maximum: 23 });
const CORE = column("is_core_observation_hour", "Hours 05 through 23 JST inclusive", "boolean");
const START = column("observed_at_jst", "Inclusive JST hour start", "timestamp_jst");
const OBSERVED_DATE = column("observed_date_jst", "JST date of the hour start", "date");
const LOCATION = column("location_id", "Stable location identifier");
const DAY_TYPE = column("calendar_day_type", "weekday or weekend_holiday");
const DOW = column("day_of_week_iso", "ISO weekday, Monday = 1", "integer", { minimum: 1, maximum: 7 });
const EVENT_ID = column("event_id", "Stable event identifier");
const SESSION_DATE = column("session_date_jst", "Published event date in JST", "date");
const PRECISION = column("time_precision", "Precision of the published schedule", undefined, { enum: EventTimePrecision });
const GOVERNANCE = [CLASSIFICATION, SOURCE_ID, DATASET_VERSION, FETCHED];
export const PEDESTRIAN_LABELS = [
  ["人流", "通行人数", "passing_count"],
  ["性別", "男性", "male_count"],
  ["性別", "女性", "female_count"],
  ["年代", "0", "age_0_count"],
  ["年代", "10", "age_10_count"],
  ["年代", "20", "age_20_count"],
  ["年代", "30", "age_30_count"],
  ["年代", "40", "age_40_count"],
  ["年代", "50", "age_50_count"],
  ["年代", "60", "age_60_count"],
  ["年代", "70", "age_70_plus_count"],
  ["滞留時間", "30秒以上1分未満滞留人数", "dwell_30s_1m_count"],
  ["滞留時間", "1分以上5分未満滞留人数", "dwell_1m_5m_count"],
  ["滞留時間", "5分以上15分未満滞留人数", "dwell_5m_15m_count"],
  ["滞留時間", "15分以上30分未満滞留人数", "dwell_15m_30m_count"],
  ["滞留時間", "30分以上滞留人数", "dwell_30m_plus_count"],
  ["通行人数", "東へ向かった人", "dir_east_count"],
  ["通行人数", "西へ向かった人", "dir_west_count"],
  ["通行人数", "南へ向かった人", "dir_south_count"],
  ["通行人数", "北へ向かった人", "dir_north_count"],
  ["エレベーター", "乗", "elevator_up_count"],
  ["エレベーター", "降", "elevator_down_count"],
  ["階段", "上", "stairs_up_count"],
  ["階段", "下", "stairs_down_count"],
] as const;
export const PEDESTRIAN_METRICS = PEDESTRIAN_LABELS.map(([, , name]) => name);
const METRIC_COLUMNS = PEDESTRIAN_LABELS.map(([group, label, name]) =>
  column(name, `${group} / ${label} (NULL if unavailable; 0 means a recorded zero)`,
    "long", { nullable: true, minimum: 0 }));
const PASSING = METRIC_COLUMNS[0];
const QUALITY = column("quality_flag", "Pedestrian measurement quality", undefined, { enum: PedestrianQualityFlag });
const STOP = column("stop_id", "GTFS stop identifier and dim_location.location_id");
const DEPARTURES = column("scheduled_departures", "Scheduled stops served; NULL outside feed coverage", "long", { nullable: true, minimum: 0 });
const BASELINE_DATE = column("baseline_date_jst", "Selected baseline date in JST", "date");
const WEATHER_METRICS = [column("air_temperature_c", "Primary temperature at the hour start", "double", { nullable: true }), column("precipitation_mm", "Primary precipitation accumulated over the slot", "double", { nullable: true }), column("sunshine_hours", "Primary sunshine accumulated over the slot", "double", { nullable: true })];
const OBS = DataClassification.OBSERVED;
const SCHED = DataClassification.SCHEDULED;
const SYN = DataClassification.SYNTHETIC_FIXTURE;
const UNVERIFIED = DataClassification.UNVERIFIED;

const analyticalTables = [
  silver("dim_location", ["location_id"], [
    LOCATION,
    column("location_type", "Location domain", undefined, { enum: LocationType }),
    column("display_name", "Source display name"),
    column("area_id", "Area grouping identifier"),
    CRS_COLUMN,
    column("longitude", "Longitude in decimal degrees", "double", { minimum: -180, maximum: 180 }),
    column("latitude", "Latitude in decimal degrees", "double", { minimum: -90, maximum: 90 }),
    column("coordinate_precision", "Reference geometry precision", undefined, { enum: CoordinatePrecision }),
    column("coordinate_basis_note", "Evidence and scope of the coordinate"),
    column("camera_count", "Number of camera devices", "integer", { nullable: true, minimum: 1 }),
    column("schema_variant", "Daily pedestrian CSV family", undefined, { nullable: true, enum: SchemaVariant }),
    column("supports_attributes", "Whether sex and age counts are available", "boolean", { nullable: true }),
    column("direction_breakdown_type", "Mutually exclusive passage components", undefined, { nullable: true, enum: DirectionBreakdownType }),
    ...GOVERNANCE,
  ], "Use the classification of the source geometry."),
  silver("dim_datetime_jst", ["observed_at_jst"], [
    START,
    column("date_jst", "Local calendar date", "date"),
    HOUR,
    DOW,
    column("day_of_week_ja", "Japanese weekday label"),
    column("is_weekend", "Saturday or Sunday", "boolean"),
    column("is_national_holiday", "Date in the versioned holiday input", "boolean"),
    DAY_TYPE,
    CORE,
  ], "Calendar only. Snapshot governance records the calendar source."),
  silver("dim_dataset_provenance", ["source_id", "dataset_version"], [
    SOURCE_ID,
    DATASET_VERSION,
    column("domain", "Source domain"),
    column("source_name", "Source title"),
    column("source_url", "Original acquisition URL"),
    column("license_note", "Terms and restrictions"),
    column("attribution_text", "Attribution text for display"),
    CLASSIFICATION,
    FETCHED,
    column("content_sha256", "SHA-256 of original source bytes or receipt inventory"),
    column("notes", "Acquisition scope and interpretation"),
  ], "Version and attribution for every contributing dataset."),
  silver("fact_pedestrian_hourly", ["location_id", "observed_date_jst", "hour_jst"], [
    LOCATION,
    OBSERVED_DATE,
    HOUR,
    START,
    ...METRIC_COLUMNS,
    CORE,
    QUALITY,
    column("notice_text", "Original outage or source notice", undefined, { nullable: true }),
    ...GOVERNANCE,
  ], "Observed counts or synthetic fixture. Missing and affected values remain NULL.", [OBS, SYN]),
  silver("fact_transit_stop_hourly", ["stop_id", "service_date_jst", "hour_jst"], [
    STOP,
    column("service_date_jst", "JST civil date of the departure slot", "date"),
    HOUR,
    START,
    DEPARTURES,
    column("active_service_ids", "Sorted active GTFS service IDs for the slot", "string_list", { nullable: true }),
    column("route_ids", "Sorted route IDs serving the stop in the slot", "string_list", { nullable: true }),
    column("feed_uid", "Selected feed archive identifier", undefined, { nullable: true }),
    column("feed_version", "Selected feed version label", undefined, { nullable: true }),
    column("feed_start_date", "First GTFS service date", "date", { nullable: true }),
    column("feed_end_date", "Last GTFS service date", "date", { nullable: true }),
    column("validity_status", "Whether a dated archive covers the target", undefined, { enum: TransitValidityStatus }),
    ...GOVERNANCE,
  ], "Scheduled values or synthetic fixture. Outside coverage use catalog provenance.", [SCHED, SYN]),
  silver("fact_weather_hourly", ["source_id", "station_id", "observed_date_jst", "hour_jst", "metric_key"], [
    SOURCE_ID,
    column("station_id", "Source weather-station identifier"),
    OBSERVED_DATE,
    HOUR,
    column("metric_key", "Normalized weather measurement identifier"),
    START,
    column("value", "Parsed numeric measurement", "double", { nullable: true }),
    column("raw_value", "Original value or quality symbol", undefined, { nullable: true }),
    column("unit", "Source measurement unit"),
    column("time_semantics", "Instant or accumulated slot", undefined, { enum: WeatherTimeSemantics }),
    column("quality_flag", "Weather value quality", undefined, { enum: WeatherQualityFlag }),
    column("phenomenon_absent", "Explicit no-phenomenon flag", "boolean", { nullable: true }),
    column("homogeneity_number", "Source homogeneity number", "integer", { nullable: true }),
    column("is_primary_source", "Eligible primary source for Gold selection", "boolean"),
    CLASSIFICATION,
    DATASET_VERSION,
    FETCHED,
  ], "Primary observations, unverified auxiliary feed or synthetic fixture.", [OBS, UNVERIFIED, SYN]),
  silver("dim_event", ["event_id"], [
    EVENT_ID,
    column("event_name", "Published event title"),
    PRECISION,
    column("venue_location_id", "Venue dim_location identifier"),
    column("nearby_camera_ids", "Declared adjacent camera identifiers", "string_list"),
    CLASSIFICATION,
    column("source_url", "Publication supporting this event"),
    column("source_fetched_at_jst", "Publication acquisition time", "timestamp_jst"),
    SOURCE_ID,
    DATASET_VERSION,
    column("notes", "Scope of published time or event details"),
  ], "Scheduled event facts or synthetic fixture.", [SCHED, SYN]),
  silver("dim_event_session", ["event_id", "session_date_jst"], [
    EVENT_ID,
    SESSION_DATE,
    column("start_time_jst", "Published local start time", "time_jst", { nullable: true }),
    column("end_time_jst", "Published local end time", "time_jst", { nullable: true }),
    PRECISION,
    column("baseline_date_jst", "Candidate baseline date", "date", { nullable: true }),
    column("comparison_camera_id", "Camera selected for comparison", undefined, { nullable: true }),
    column("comparison_window_start_jst", "Inclusive comparison start", "time_jst", { nullable: true }),
    column("comparison_window_end_jst", "Exclusive comparison end", "time_jst", { nullable: true }),
  ], "Inherited from dim_event through event_id."),
  gold("gold_pedestrian_hourly_with_weather", ["location_id", "observed_date_jst", "hour_jst"], [
    LOCATION,
    OBSERVED_DATE,
    HOUR,
    START,
    PASSING,
    QUALITY,
    CORE,
    DOW,
    DAY_TYPE,
    column("day_of_week_ja", "Japanese weekday label"),
    column("is_weekend", "Saturday or Sunday", "boolean"),
    column("is_national_holiday", "Date in the versioned holiday input", "boolean"),
    column("display_name", "Location display name"),
    column("area_id", "Area grouping identifier"),
    CRS_COLUMN,
    column("longitude", "Longitude in decimal degrees", "double", { minimum: -180, maximum: 180 }),
    column("latitude", "Latitude in decimal degrees", "double", { minimum: -90, maximum: 90 }),
    column("coordinate_precision", "Location geometry precision", undefined, { enum: CoordinatePrecision }),
    ...WEATHER_METRICS,
    column("precipitation_phenomenon_absent", "Explicit primary precipitation absence", "boolean", { nullable: true }),
    column("weather_station_id", "Primary station selected for the mart"),
    column("weather_source_id", "Primary weather source identifier"),
    ...GOVERNANCE,
  ], "Inherit count classification. Weather attribution remains in Silver.", [OBS, SYN]),
  gold("gold_pedestrian_by_hour_dow", ["location_id", "calendar_day_type", "day_of_week_iso", "hour_jst"], [
    LOCATION,
    DAY_TYPE,
    DOW,
    HOUR,
    CORE,
    column("average_passing_count", "Mean of non-NULL counts", "double", { nullable: true }),
    column("total_passing_count", "Sum of non-NULL counts; NULL if all missing", "long", { nullable: true, minimum: 0 }),
    column("valid_sample_count", "Number of non-NULL samples including 0", "long", { minimum: 0 }),
    column("missing_sample_count", "Number of explicit NULL samples", "long", { minimum: 0 }),
    column("zero_sample_count", "Number of recorded 0 samples", "long", { minimum: 0 }),
    CLASSIFICATION,
  ], "Inherit the classification of the count series.", [OBS, SYN]),
  gold("gold_location_tram_access", ["camera_location_id", "stop_location_id"], [
    column("camera_location_id", "Camera dim_location identifier"),
    column("stop_location_id", "Tram stop dim_location identifier"),
    column("distance_meters", "Haversine straight-line distance", "double", { minimum: 0 }),
    column("estimated_walk_minutes", "Straight-line distance divided by 80 m/min", "double", { minimum: 0 }),
    column("distance_rank", "Distance rank within camera, ties broken by stop ID", "integer", { minimum: 1 }),
    CLASSIFICATION,
  ], "Estimated relation between reference points, or synthetic fixture.", [DataClassification.ESTIMATED, SYN]),
  gold("gold_ripple_event_comparison", ["event_id", "event_date_jst", "baseline_date_jst", "location_id", "hour_jst"], [
    EVENT_ID,
    column("event_date_jst", "JST comparison date", "date"),
    BASELINE_DATE,
    LOCATION,
    HOUR,
    column("observed_count", "Observed event-date passages", "long", { nullable: true, minimum: 0 }),
    column("baseline_count", "Observed baseline passages", "long", { nullable: true, minimum: 0 }),
    column("delta_count", "Event minus baseline; NULL if either is missing", "long", { nullable: true }),
    column("delta_rate", "Delta divided by baseline; NULL at zero or missing baseline", "double", { nullable: true }),
    column("weather_matched", "Same usable precipitation value and absence flag; NULL if unknown", "boolean", { nullable: true }),
    column("event_precip_mm", "Primary precipitation on event date", "double", { nullable: true, minimum: 0 }),
    column("baseline_precip_mm", "Primary precipitation on baseline date", "double", { nullable: true, minimum: 0 }),
    column("valid_hour_slot", "Complete published hour slot with two count values", "boolean"),
    column("causal_disclaimer", "Scope of inference from observed differences"),
    CLASSIFICATION,
  ], "Observed difference or synthetic fixture.", [OBS, SYN]),
];

export const TABLES: Readonly<Record<string, TableContract>> = Object.fromEntries(
  analyticalTables.map((table) => [table.name, table]),
);

export const BRONZE_RECEIPT = tableContract("bronze_receipt", "bronze", ["source_id", "dataset_version", "object_path"], [
    SOURCE_ID,
    DATASET_VERSION,
    column("object_path", "Relative path of the original object"),
    column("source_url", "Original request URL"),
    FETCHED,
    column("http_status", "HTTP response when acquired", "integer"),
    column("content_sha256", "SHA-256 of received original bytes", undefined, { nullable: true }),
    column("encoding", "Original text encoding if applicable", undefined, { nullable: true }),
    column("ingestion_options", "JSON-encoded acquisition or export options"),
    CLASSIFICATION,
], "Propagate the source classification. Missing objects receive receipts without content.");
