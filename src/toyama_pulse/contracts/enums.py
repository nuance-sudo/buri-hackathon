from enum import StrEnum


class DataClassification(StrEnum):
    OBSERVED = "observed"
    SCHEDULED = "scheduled"
    ESTIMATED = "estimated"
    ADMINISTRATIVE_PLAN = "administrative_plan"
    VIRTUAL_SCENARIO = "virtual_scenario"
    SYNTHETIC_FIXTURE = "synthetic_fixture"
    UNVERIFIED = "unverified"


class LocationType(StrEnum):
    CAMERA = "camera"
    TRAM_STOP = "tram_stop"
    EVENT_VENUE = "event_venue"


class SchemaVariant(StrEnum):
    STANDARD_16 = "standard_16"
    STATION_4WAY_10 = "station_4way_10"
    UNDERPASS_6PART_22 = "underpass_6part_22"


class PedestrianQualityFlag(StrEnum):
    OK = "ok"
    MISSING_SOURCE_FILE = "missing_source_file"
    DEVICE_OUTAGE_NOTICE = "device_outage_notice"
    ALL_ZERO_UNANNOTATED = "all_zero_unannotated"


class TransitValidityStatus(StrEnum):
    VALID = "valid"
    OUT_OF_FEED_VALIDITY = "out_of_feed_validity"


class WeatherTimeSemantics(StrEnum):
    INSTANT_AT_HOUR_START = "instant_at_hour_start"
    ACCUMULATED_HOUR_SLOT = "accumulated_hour_slot"


class WeatherQualityFlag(StrEnum):
    NORMAL = "normal"
    QUASI_NORMAL = "quasi_normal"
    INSUFFICIENT = "insufficient"
    MISSING = "missing"
    UNAVAILABLE = "unavailable"
    SUSPECT = "suspect"
    NO_PHENOMENON = "no_phenomenon"
    UNVERIFIED_AUXILIARY = "unverified_auxiliary"


class EventTimePrecision(StrEnum):
    EXACT_DATETIME = "exact_datetime"
    MULTI_DAY_PER_DAY_HOURS = "multi_day_per_day_hours"
    START_TIME_ONLY = "start_time_only"
    DATE_ONLY = "date_only"


class CoordinatePrecision(StrEnum):
    GTFS_STOP_OFFICIAL = "gtfs_stop_official"
    BUILDING_FRONT_REFERENCE = "building_front_reference"
    STATION_CONCOURSE_REFERENCE = "station_concourse_reference"
    STATION_REFERENCE = "station_reference"
    STREET_ADDRESS_REFERENCE = "street_address_reference"
    LANDMARK_REFERENCE = "landmark_reference"
    APPROXIMATE_STREET_BLOCK = "approximate_street_block"
    SYNTHETIC_REFERENCE = "synthetic_reference"


class DirectionBreakdownType(StrEnum):
    NONE = "none"
    CARDINAL_4WAY = "cardinal_4way"
    UNDERPASS_6PART = "underpass_6part"
