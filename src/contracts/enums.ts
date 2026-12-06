export const DataClassification = {
  OBSERVED: "observed",
  SCHEDULED: "scheduled",
  ESTIMATED: "estimated",
  ADMINISTRATIVE_PLAN: "administrative_plan",
  VIRTUAL_SCENARIO: "virtual_scenario",
  SYNTHETIC_FIXTURE: "synthetic_fixture",
  UNVERIFIED: "unverified",
} as const;
export type DataClassification = typeof DataClassification[keyof typeof DataClassification];

export const LocationType = {
  CAMERA: "camera",
  TRAM_STOP: "tram_stop",
  EVENT_VENUE: "event_venue",
} as const;
export type LocationType = typeof LocationType[keyof typeof LocationType];

export const SchemaVariant = {
  STANDARD_16: "standard_16",
  STATION_4WAY_10: "station_4way_10",
  UNDERPASS_6PART_22: "underpass_6part_22",
} as const;
export type SchemaVariant = typeof SchemaVariant[keyof typeof SchemaVariant];

export const PedestrianQualityFlag = {
  OK: "ok",
  MISSING_SOURCE_FILE: "missing_source_file",
  DEVICE_OUTAGE_NOTICE: "device_outage_notice",
  ALL_ZERO_UNANNOTATED: "all_zero_unannotated",
} as const;
export type PedestrianQualityFlag = typeof PedestrianQualityFlag[keyof typeof PedestrianQualityFlag];

export const TransitValidityStatus = {
  VALID: "valid",
  OUT_OF_FEED_VALIDITY: "out_of_feed_validity",
} as const;
export type TransitValidityStatus = typeof TransitValidityStatus[keyof typeof TransitValidityStatus];

export const WeatherTimeSemantics = {
  INSTANT_AT_HOUR_START: "instant_at_hour_start",
  ACCUMULATED_HOUR_SLOT: "accumulated_hour_slot",
} as const;
export type WeatherTimeSemantics = typeof WeatherTimeSemantics[keyof typeof WeatherTimeSemantics];

export const WeatherQualityFlag = {
  NORMAL: "normal",
  QUASI_NORMAL: "quasi_normal",
  INSUFFICIENT: "insufficient",
  MISSING: "missing",
  UNAVAILABLE: "unavailable",
  SUSPECT: "suspect",
  NO_PHENOMENON: "no_phenomenon",
  UNVERIFIED_AUXILIARY: "unverified_auxiliary",
} as const;
export type WeatherQualityFlag = typeof WeatherQualityFlag[keyof typeof WeatherQualityFlag];

export const EventTimePrecision = {
  EXACT_DATETIME: "exact_datetime",
  MULTI_DAY_PER_DAY_HOURS: "multi_day_per_day_hours",
  START_TIME_ONLY: "start_time_only",
  DATE_ONLY: "date_only",
} as const;
export type EventTimePrecision = typeof EventTimePrecision[keyof typeof EventTimePrecision];

export const CoordinatePrecision = {
  GTFS_STOP_OFFICIAL: "gtfs_stop_official",
  BUILDING_FRONT_REFERENCE: "building_front_reference",
  STATION_CONCOURSE_REFERENCE: "station_concourse_reference",
  STATION_REFERENCE: "station_reference",
  STREET_ADDRESS_REFERENCE: "street_address_reference",
  LANDMARK_REFERENCE: "landmark_reference",
  APPROXIMATE_STREET_BLOCK: "approximate_street_block",
  SYNTHETIC_REFERENCE: "synthetic_reference",
} as const;
export type CoordinatePrecision = typeof CoordinatePrecision[keyof typeof CoordinatePrecision];

export const DirectionBreakdownType = {
  NONE: "none",
  CARDINAL_4WAY: "cardinal_4way",
  UNDERPASS_6PART: "underpass_6part",
} as const;
export type DirectionBreakdownType = typeof DirectionBreakdownType[keyof typeof DirectionBreakdownType];
