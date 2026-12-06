"""Schema registry for the twelve analytical tables and Bronze ingestion receipts."""
from dataclasses import dataclass
from enum import StrEnum

from .constants import CRS, SCHEMA_VERSION, TIMEZONE
from .enums import (
    CoordinatePrecision, DataClassification, DirectionBreakdownType, EventTimePrecision,
    LocationType, PedestrianQualityFlag, SchemaVariant, TransitValidityStatus,
    WeatherQualityFlag, WeatherTimeSemantics,
)


@dataclass(frozen=True)
class TypeMapping:
    duckdb: str
    parquet: str
    spark: str
    json_type: str
    json_format: str | None = None


TYPE_MAPPINGS = {
    "string": TypeMapping("VARCHAR", "BYTE_ARRAY (UTF8)", "string", "string"),
    "integer": TypeMapping("INTEGER", "INT32", "integer", "integer"),
    "long": TypeMapping("BIGINT", "INT64", "long", "integer"),
    "double": TypeMapping("DOUBLE", "DOUBLE", "double", "number"),
    "boolean": TypeMapping("BOOLEAN", "BOOLEAN", "boolean", "boolean"),
    "date": TypeMapping("DATE", "INT32 (DATE)", "date", "string", "date"),
    "timestamp_jst": TypeMapping(
        "TIMESTAMP WITH TIME ZONE", "INT64 (TIMESTAMP_MICROS, UTC)", "timestamp", "string", "date-time",
    ),
    "time_jst": TypeMapping("VARCHAR", "BYTE_ARRAY (UTF8)", "string", "string", "time"),
    "string_list": TypeMapping("VARCHAR[]", "LIST<BYTE_ARRAY (UTF8)>", "array<string>", "array"),
}


@dataclass(frozen=True)
class Column:
    name: str
    description: str
    logical_type: str = "string"
    nullable: bool = False
    enum: type[StrEnum] | None = None
    minimum: float | None = None
    maximum: float | None = None
    constant: str | None = None

    @property
    def duckdb_type(self):
        return TYPE_MAPPINGS[self.logical_type].duckdb

    @property
    def parquet_physical_type(self):
        return TYPE_MAPPINGS[self.logical_type].parquet

    @property
    def fabric_spark_type(self):
        return TYPE_MAPPINGS[self.logical_type].spark

    def metadata(self):
        return {
            "name": self.name, "logical_type": self.logical_type, "duckdb_type": self.duckdb_type,
            "parquet_physical_type": self.parquet_physical_type, "fabric_spark_type": self.fabric_spark_type,
            "nullable": self.nullable, "description": self.description,
        }

    def json_schema(self):
        mapping = TYPE_MAPPINGS[self.logical_type]
        schema = {"type": mapping.json_type, "description": self.description}
        if mapping.json_format:
            schema["format"] = mapping.json_format
        if self.logical_type == "timestamp_jst":
            schema["pattern"] = r"\+09:00$"
        if self.logical_type == "time_jst":
            schema.pop("format")
            schema["pattern"] = r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$"
        if self.logical_type == "string_list":
            schema["items"] = {"type": "string"}
        if self.enum is not None:
            schema["enum"] = list(self.enum)
        for key, value in (("minimum", self.minimum), ("maximum", self.maximum), ("const", self.constant)):
            if value is not None:
                schema[key] = value
        if self.nullable:
            return {"anyOf": [schema, {"type": "null"}]}
        return schema

    def spark_field(self):
        spark_type = self.fabric_spark_type
        if spark_type == "array<string>":
            spark_type = {"type": "array", "elementType": "string", "containsNull": False}
        return {"name": self.name, "type": spark_type, "nullable": self.nullable, "metadata": {}}


@dataclass(frozen=True)
class TableContract:
    name: str
    layer: str
    primary_key: tuple[str, ...]
    columns: tuple[Column, ...]
    classification_rule: str
    allowed_classifications: tuple[DataClassification, ...] = ()

    def json_schema(self):
        return {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "title": self.name,
            "type": "object",
            "properties": {column.name: column.json_schema() for column in self.columns},
            "required": [column.name for column in self.columns],
            "additionalProperties": False,
            "x-primary-key": list(self.primary_key),
            "x-schema-version": SCHEMA_VERSION,
            "x-timezone": TIMEZONE,
            "x-crs": CRS,
            "x-data-classification-rule": self.classification_rule,
        }

    def spark_schema(self):
        return {"type": "struct", "fields": [column.spark_field() for column in self.columns]}


C = Column
SOURCE_ID = C("source_id", "Stable source identifier")
DATASET_VERSION = C("dataset_version", "Immutable source dataset version")
FETCHED = C("fetched_at_jst", "Source acquisition timestamp in JST", "timestamp_jst")
CLASSIFICATION = C("data_classification", "How the underlying data was produced", enum=DataClassification)
CRS_COLUMN = C("crs", "Horizontal coordinate reference system", constant=CRS)
HOUR = C("hour_jst", "Start hour of the JST slot", "integer", minimum=0, maximum=23)
CORE = C("is_core_observation_hour", "Hours 05 through 23 JST inclusive", "boolean")
START = C("observed_at_jst", "Inclusive JST hour start", "timestamp_jst")
OBSERVED_DATE = C("observed_date_jst", "JST date of the hour start", "date")
LOCATION = C("location_id", "Stable location identifier")
DAY_TYPE = C("calendar_day_type", "weekday or weekend_holiday")
DOW = C("day_of_week_iso", "ISO weekday, Monday = 1", "integer", minimum=1, maximum=7)
EVENT_ID = C("event_id", "Stable event identifier")
SESSION_DATE = C("session_date_jst", "Published event date in JST", "date")
PRECISION = C("time_precision", "Precision of the published schedule", enum=EventTimePrecision)
GOVERNANCE = (CLASSIFICATION, SOURCE_ID, DATASET_VERSION, FETCHED)


PEDESTRIAN_LABELS = {
    ("人流", "通行人数"): "passing_count",
    ("性別", "男性"): "male_count",
    ("性別", "女性"): "female_count",
    **{
        ("年代", str(age)): f"age_{age}_count" for age in range(0, 70, 10)
    },
    ("年代", "70"): "age_70_plus_count",
    ("滞留時間", "30秒以上1分未満滞留人数"): "dwell_30s_1m_count",
    ("滞留時間", "1分以上5分未満滞留人数"): "dwell_1m_5m_count",
    ("滞留時間", "5分以上15分未満滞留人数"): "dwell_5m_15m_count",
    ("滞留時間", "15分以上30分未満滞留人数"): "dwell_15m_30m_count",
    ("滞留時間", "30分以上滞留人数"): "dwell_30m_plus_count",
    ("通行人数", "東へ向かった人"): "dir_east_count",
    ("通行人数", "西へ向かった人"): "dir_west_count",
    ("通行人数", "南へ向かった人"): "dir_south_count",
    ("通行人数", "北へ向かった人"): "dir_north_count",
    ("エレベーター", "乗"): "elevator_up_count",
    ("エレベーター", "降"): "elevator_down_count",
    ("階段", "上"): "stairs_up_count",
    ("階段", "下"): "stairs_down_count",
}
PEDESTRIAN_METRICS = tuple(PEDESTRIAN_LABELS.values())
METRIC_COLUMNS = tuple(
    C(name, f"{group} / {label} (NULL if unavailable; 0 means a recorded zero)", "long", True, minimum=0)
    for (group, label), name in PEDESTRIAN_LABELS.items()
)
PASSING = METRIC_COLUMNS[0]
QUALITY = C("quality_flag", "Pedestrian measurement quality", enum=PedestrianQualityFlag)
STOP = C("stop_id", "GTFS stop identifier and dim_location.location_id")
DEPARTURES = C("scheduled_departures", "Scheduled stops served; NULL outside feed coverage", "long", True, minimum=0)
BASELINE_DATE = C("baseline_date_jst", "Selected baseline date in JST", "date")
WEATHER_METRICS = (
    C("air_temperature_c", "Primary temperature at the hour start", "double", True),
    C("precipitation_mm", "Primary precipitation accumulated over the slot", "double", True),
    C("sunshine_hours", "Primary sunshine accumulated over the slot", "double", True),
)

OBS = DataClassification.OBSERVED
SCHED = DataClassification.SCHEDULED
SYN = DataClassification.SYNTHETIC_FIXTURE
UNVERIFIED = DataClassification.UNVERIFIED


def silver(name, key, columns, rule, allowed=()):
    return TableContract(name, "silver", key, columns, rule, allowed)


def gold(name, key, columns, rule, allowed=()):
    return TableContract(name, "gold", key, columns, rule, allowed)


TABLES = {table.name: table for table in (
    silver("dim_location", ("location_id",), (
        LOCATION, C("location_type", "Location domain", enum=LocationType),
        C("display_name", "Source display name"), C("area_id", "Area grouping identifier"),
        CRS_COLUMN, C("longitude", "Longitude in decimal degrees", "double", minimum=-180, maximum=180),
        C("latitude", "Latitude in decimal degrees", "double", minimum=-90, maximum=90),
        C("coordinate_precision", "Reference geometry precision", enum=CoordinatePrecision),
        C("coordinate_basis_note", "Evidence and scope of the coordinate"),
        C("camera_count", "Number of camera devices", "integer", True, minimum=1),
        C("schema_variant", "Daily pedestrian CSV family", nullable=True, enum=SchemaVariant),
        C("supports_attributes", "Whether sex and age counts are available", "boolean", True),
        C("direction_breakdown_type", "Mutually exclusive passage components",
          nullable=True, enum=DirectionBreakdownType),
        *GOVERNANCE,
    ), "Use the classification of the source geometry."),
    silver("dim_datetime_jst", ("observed_at_jst",), (
        START, C("date_jst", "Local calendar date", "date"), HOUR, DOW,
        C("day_of_week_ja", "Japanese weekday label"),
        C("is_weekend", "Saturday or Sunday", "boolean"),
        C("is_national_holiday", "Date in the versioned holiday input", "boolean"),
        DAY_TYPE, CORE,
    ), "Calendar only. Snapshot governance records the calendar source."),
    silver("dim_dataset_provenance", ("source_id", "dataset_version"), (
        SOURCE_ID, DATASET_VERSION, C("domain", "Source domain"), C("source_name", "Source title"),
        C("source_url", "Original acquisition URL"), C("license_note", "Terms and restrictions"),
        C("attribution_text", "Attribution text for display"), CLASSIFICATION, FETCHED,
        C("content_sha256", "SHA-256 of original source bytes or receipt inventory"),
        C("notes", "Acquisition scope and interpretation"),
    ), "Version and attribution for every contributing dataset."),
    silver("fact_pedestrian_hourly", ("location_id", "observed_date_jst", "hour_jst"), (
        LOCATION, OBSERVED_DATE, HOUR, START, *METRIC_COLUMNS, CORE, QUALITY,
        C("notice_text", "Original outage or source notice", nullable=True), *GOVERNANCE,
    ), "Observed counts or synthetic fixture. Missing and affected values remain NULL.", (OBS, SYN)),
    silver("fact_transit_stop_hourly", ("stop_id", "service_date_jst", "hour_jst"), (
        STOP, C("service_date_jst", "JST civil date of the departure slot", "date"), HOUR, START, DEPARTURES,
        C("active_service_ids", "Sorted active GTFS service IDs for the slot", "string_list", True),
        C("route_ids", "Sorted route IDs serving the stop in the slot", "string_list", True),
        C("feed_uid", "Selected feed archive identifier", nullable=True),
        C("feed_version", "Selected feed version label", nullable=True),
        C("feed_start_date", "First GTFS service date", "date", True),
        C("feed_end_date", "Last GTFS service date", "date", True),
        C("validity_status", "Whether a dated archive covers the target", enum=TransitValidityStatus),
        *GOVERNANCE,
    ), "Scheduled values or synthetic fixture. Outside coverage use catalog provenance.", (SCHED, SYN)),
    silver("fact_weather_hourly", ("source_id", "station_id", "observed_date_jst", "hour_jst", "metric_key"), (
        SOURCE_ID, C("station_id", "Source weather-station identifier"), OBSERVED_DATE, HOUR,
        C("metric_key", "Normalized weather measurement identifier"), START,
        C("value", "Parsed numeric measurement", "double", True),
        C("raw_value", "Original value or quality symbol", nullable=True),
        C("unit", "Source measurement unit"),
        C("time_semantics", "Instant or accumulated slot", enum=WeatherTimeSemantics),
        C("quality_flag", "Weather value quality", enum=WeatherQualityFlag),
        C("phenomenon_absent", "Explicit no-phenomenon flag", "boolean", True),
        C("homogeneity_number", "Source homogeneity number", "integer", True),
        C("is_primary_source", "Eligible primary source for Gold selection", "boolean"),
        CLASSIFICATION, DATASET_VERSION, FETCHED,
    ), "Primary observations, unverified auxiliary feed or synthetic fixture.", (OBS, UNVERIFIED, SYN)),
    silver("dim_event", ("event_id",), (
        EVENT_ID, C("event_name", "Published event title"), PRECISION,
        C("venue_location_id", "Venue dim_location identifier"),
        C("nearby_camera_ids", "Declared adjacent camera identifiers", "string_list"),
        CLASSIFICATION, C("source_url", "Publication supporting this event"),
        C("source_fetched_at_jst", "Publication acquisition time", "timestamp_jst"),
        SOURCE_ID, DATASET_VERSION, C("notes", "Scope of published time or event details"),
    ), "Scheduled event facts or synthetic fixture.", (SCHED, SYN)),
    silver("dim_event_session", ("event_id", "session_date_jst"), (
        EVENT_ID, SESSION_DATE, C("start_time_jst", "Published local start time", "time_jst", True),
        C("end_time_jst", "Published local end time", "time_jst", True), PRECISION,
        C("baseline_date_jst", "Candidate baseline date", "date", True),
        C("comparison_camera_id", "Camera selected for comparison", nullable=True),
        C("comparison_window_start_jst", "Inclusive comparison start", "time_jst", True),
        C("comparison_window_end_jst", "Exclusive comparison end", "time_jst", True),
    ), "Inherited from dim_event through event_id."),
    gold("gold_pedestrian_hourly_with_weather", ("location_id", "observed_date_jst", "hour_jst"), (
        LOCATION, OBSERVED_DATE, HOUR, START, PASSING, QUALITY, CORE, DOW, DAY_TYPE,
        C("day_of_week_ja", "Japanese weekday label"), C("is_weekend", "Saturday or Sunday", "boolean"),
        C("is_national_holiday", "Date in the versioned holiday input", "boolean"),
        C("display_name", "Location display name"), C("area_id", "Area grouping identifier"),
        CRS_COLUMN, C("longitude", "Longitude in decimal degrees", "double", minimum=-180, maximum=180),
        C("latitude", "Latitude in decimal degrees", "double", minimum=-90, maximum=90),
        C("coordinate_precision", "Location geometry precision", enum=CoordinatePrecision),
        *WEATHER_METRICS, C("precipitation_phenomenon_absent", "Explicit primary precipitation absence",
                            "boolean", True),
        C("weather_station_id", "Primary station selected for the mart"),
        C("weather_source_id", "Primary weather source identifier"),
        *GOVERNANCE,
    ), "Inherit count classification. Weather attribution remains in Silver.", (OBS, SYN)),
    gold("gold_pedestrian_by_hour_dow", ("location_id", "calendar_day_type", "day_of_week_iso", "hour_jst"), (
        LOCATION, DAY_TYPE, DOW, HOUR, CORE,
        C("average_passing_count", "Mean of non-NULL counts", "double", True),
        C("total_passing_count", "Sum of non-NULL counts; NULL if all missing", "long", True, minimum=0),
        C("valid_sample_count", "Number of non-NULL samples including 0", "long", minimum=0),
        C("missing_sample_count", "Number of explicit NULL samples", "long", minimum=0),
        C("zero_sample_count", "Number of recorded 0 samples", "long", minimum=0),
        CLASSIFICATION,
    ), "Inherit the classification of the count series.", (OBS, SYN)),
    gold("gold_location_tram_access", ("camera_location_id", "stop_location_id"), (
        C("camera_location_id", "Camera dim_location identifier"),
        C("stop_location_id", "Tram stop dim_location identifier"),
        C("distance_meters", "Haversine straight-line distance", "double", minimum=0),
        C("estimated_walk_minutes", "Straight-line distance divided by 80 m/min", "double", minimum=0),
        C("distance_rank", "Distance rank within camera, ties broken by stop ID", "integer", minimum=1),
        CLASSIFICATION,
    ), "Estimated relation between reference points, or synthetic fixture.", (DataClassification.ESTIMATED, SYN)),
    gold("gold_ripple_event_comparison", ("event_id", "event_date_jst", "baseline_date_jst", "location_id", "hour_jst"), (
        EVENT_ID, C("event_date_jst", "JST comparison date", "date"), BASELINE_DATE, LOCATION, HOUR,
        C("observed_count", "Observed event-date passages", "long", True, minimum=0),
        C("baseline_count", "Observed baseline passages", "long", True, minimum=0),
        C("delta_count", "Event minus baseline; NULL if either is missing", "long", True),
        C("delta_rate", "Delta divided by baseline; NULL at zero or missing baseline", "double", True),
        C("weather_matched", "Same usable precipitation value and absence flag; NULL if unknown",
          "boolean", True),
        C("event_precip_mm", "Primary precipitation on event date", "double", True, minimum=0),
        C("baseline_precip_mm", "Primary precipitation on baseline date", "double", True, minimum=0),
        C("valid_hour_slot", "Complete published hour slot with two count values", "boolean"),
        C("causal_disclaimer", "Scope of inference from observed differences"),
        CLASSIFICATION,
    ), "Observed difference or synthetic fixture.", (OBS, SYN)),
)}

# Bronze receipts catalog immutable raw objects. The raw CSV/JSON/ZIP bytes retain their source schema.
BRONZE_RECEIPT = TableContract("bronze_receipt", "bronze", ("source_id", "dataset_version", "object_path"), (
    SOURCE_ID, DATASET_VERSION, C("object_path", "Relative path of the original object"),
    C("source_url", "Original request URL"), FETCHED,
    C("http_status", "HTTP response when acquired", "integer"),
    C("content_sha256", "SHA-256 of received original bytes", nullable=True),
    C("encoding", "Original text encoding if applicable", nullable=True),
    C("ingestion_options", "JSON-encoded acquisition or export options"),
    CLASSIFICATION,
), "Propagate the source classification. Missing objects receive receipts without content.")


def json_schema(table_name: str) -> dict:
    return (BRONZE_RECEIPT if table_name == BRONZE_RECEIPT.name else TABLES[table_name]).json_schema()
