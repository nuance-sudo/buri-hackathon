import { CRS } from "./constants.js";
import { CoordinatePrecision, DataClassification } from "./enums.js";
import { column } from "./schemas.js";
import type { TableContract } from "./schemas.js";

export const RADII_M = [250, 500] as const;
export type RadiusM = typeof RADII_M[number];
export const ALLOCATION_METHOD = "area_weighted_250m_circle";

const VERSION = [
  column("stat_reference_date", "JST civil date of the underlying population statistics", "date"),
  column("published_at_jst", "Earliest defensible availability of this assembled version", "timestamp_jst"),
  column("valid_from_date", "Inclusive start of statistical validity", "date"),
  column("valid_until_date", "Exclusive end of validity, null if open", "date", { nullable: true }),
  column("crs", "Horizontal coordinate system", "string", { constant: CRS }),
  column("data_classification", "Estimated from municipal aggregate layers or synthetic", "string", { enum: DataClassification }),
  column("source_id", "Source bundle identifier"),
  column("dataset_version", "Version of source bytes and transformation"),
  column("fetched_at_jst", "JST acquisition time of the complete bundle", "timestamp_jst"),
];

function featureTable(name: string, primaryKey: string[], columns: TableContract["columns"], version = VERSION): TableContract {
  return {
    name, layer: "gold", primaryKey, columns: [...columns, ...version],
    classificationRule: "Estimated when derived from published statistics, or synthetic fixture.",
    allowedClassifications: [DataClassification.ESTIMATED, DataClassification.SYNTHETIC_FIXTURE],
  };
}

const nonnegative = { minimum: 0 };
const nullableRatio = { nullable: true, minimum: 0, maximum: 1 };
const missing = { nullable: true };

export const MESH_FEATURE_TABLES = {
  gold_mesh_profile: featureTable("gold_mesh_profile", ["mesh_code_250m", "stat_reference_date"], [
    column("mesh_code_250m", "JIS X 0410 quarter regional mesh code", "string", { pattern: "^[0-9]{4}[0-7]{2}[0-9]{2}[1-4]{2}$" }),
    column("center_longitude", "Mesh center longitude in degrees", "double", { minimum: -180, maximum: 180 }),
    column("center_latitude", "Mesh center latitude in degrees", "double", { minimum: -90, maximum: 90 }),
    column("stat_year_label", "Source statistics year label, e.g. R7"),
    column("population_total", "Published residents, null if suppressed or unavailable", "long", { ...nonnegative, ...missing }),
    column("population_density_band", "Publisher's density class label", "string", missing),
    column("population_delta_r3_r7", "R7 minus R3 residents when both counts are available", "long", missing),
    column("social_change_net", "Published net migration from June 2021 to June 2024", "long", missing),
    column("commercial_walk_flag", "Published 500 m commercial walking-area membership", "boolean", missing),
    column("commercial_market_flag", "Published 2 km commercial market-area membership", "boolean", missing),
    column("public_facility_flag", "Published 2 km public facility area membership", "boolean", missing),
  ]),
  gold_location_mesh_features: featureTable(
    "gold_location_mesh_features", ["location_id", "radius_m", "stat_reference_date"], [
      column("location_id", "Stable observation location identifier"),
      column("radius_m", "Circle radius in projected meters", "integer", { enum: { NEAR: RADII_M[0], WIDE: RADII_M[1] } }),
      column("allocation_method", "Mesh/circle intersection area divided by mesh area", "string", { constant: ALLOCATION_METHOD }),
      column("intersecting_mesh_count", "Grid cells with a positive area intersection", "integer", nonnegative),
      column("valid_mesh_count", "Intersecting cells with a published count, including zero", "integer", nonnegative),
      column("missing_mesh_count", "Intersecting cells without a published count", "integer", nonnegative),
      column("coverage_ratio", "Fraction of full circle with a published population count", "double", { minimum: 0, maximum: 1 }),
      column("population_weighted_sum", "Population allocated from supported cells", "double", { ...nonnegative, ...missing }),
      column("population_density_per_km2", "Allocated population divided by area with known population (km²)", "double", { ...nonnegative, ...missing }),
      column("population_delta_r3_r7_weighted_sum", "R7 minus R3 population allocated from cells with both counts", "double", missing),
      column("population_delta_coverage_ratio", "Circle fraction with both population counts, null if no version", "double", nullableRatio),
      column("social_change_net_weighted_sum", "Net migration allocated from cells with published values", "double", missing),
      column("social_change_coverage_ratio", "Circle fraction with published net migration, null if no version", "double", nullableRatio),
      column("commercial_walk_coverage_ratio", "Circle fraction supported by published commercial walking polygons", "double", nullableRatio),
      column("commercial_market_coverage_ratio", "Circle fraction supported by published commercial market polygons", "double", nullableRatio),
      column("public_facility_coverage_ratio", "Circle fraction supported by published public facility polygons", "double", nullableRatio),
      column("coordinate_precision", "Precision classification of the input reference point", "string", { enum: CoordinatePrecision }),
    ],
  ),
};

export const MUNICIPAL_PARKING_SCOPE = "富山市営4施設の利用実績。民間駐車場や全来街者数は含まない。";
export const URBAN_TABLE = "gold_location_urban_structure";
const urbanVersion = VERSION.map((field) => {
  if (field.name === "stat_reference_date") return { ...field, description: "JST date label of the Overture release" };
  if (field.name === "data_classification") return { ...field, description: "Estimated from public sources, or synthetic fixture" };
  return field;
});

const count = (name: string, description: string) => column(name, description, "integer", nonnegative);
const metric = (name: string, description: string) => column(name, description, "double", nonnegative);
const optional = (name: string, description: string, type: "long" | "double" | "integer") =>
  column(name, description, type, { ...nonnegative, ...missing });

export const STATIC_FEATURE_TABLES = {
  ...MESH_FEATURE_TABLES,
  [URBAN_TABLE]: featureTable(URBAN_TABLE, ["location_id", "radius_m", "stat_reference_date"], [
    column("location_id", "Stable observation location identifier"),
    column("radius_m", "Circle radius in projected meters", "integer", { enum: { NEAR: RADII_M[0], WIDE: RADII_M[1] } }),
    column("overture_release", "Pinned Overture Maps release"),
    count("poi_total_count", "Retained points of interest within the circle"),
    count("poi_food_drink_count", "Retained food and drink points"),
    count("poi_retail_count", "Retained retail points"),
    count("poi_public_culture_count", "Retained public or cultural facilities"),
    count("poi_deduplicated_count", "In-circle source records removed by deduplication"),
    metric("road_total_length_m", "Sum of in-circle lengths of mapped road segments"),
    metric("road_density_km_per_km2", "Mapped road kilometers divided by full circle area in square kilometers"),
    metric("road_pedestrian_length_m", "In-circle length of footway, pedestrian, path and steps classes"),
    column("road_pedestrian_ratio", "Pedestrian length divided by mapped length, null if denominator is zero", "double", nullableRatio),
    column("road_length_by_class_json", "JSON object of in-circle road length in meters by source road class"),
    column("census_survey_year", "Japanese fiscal year of the survey", "integer", { enum: { R3: 2021 } }),
    count("census_matched_section_count", "In-circle reference points from the verified subset of surveyed sections"),
    count("census_observed_section_count", "In-circle sections with a local R3 observation"),
    column("census_nearest_section_id", "Closest matched section reference point, null when the subset is empty", "string", missing),
    optional("census_nearest_distance_m", "Straight-line distance to closest matched section reference point across the subset", "double"),
    column("census_nearest_observed", "Whether the closest matched section has a local R3 observation", "boolean", missing),
    column("census_nearest_volume_status", "Quality and origin of the nearest section traffic profile", "string", { ...missing,
      enum: { LOCAL: "r3_local_observed", SHARED: "r3_observed_elsewhere", OTHER: "not_r3_observed" } }),
    column("census_nearest_observation_hours", "Measured hours at the contributing survey station, null for modeled profiles", "integer",
      { ...missing, enum: { DAY: 12, FULL: 24 } }),
    optional("census_nearest_volume_12h", "Published bidirectional daytime traffic for nearest section", "long"),
    optional("census_nearest_volume_24h", "Published bidirectional 24-hour traffic, may be estimated", "long"),
    optional("census_nearest_congestion_ratio", "Published volume to capacity ratio", "double"),
    optional("census_nearest_lanes", "Published lane count for nearest section", "integer"),
    optional("census_nearest_road_width_m", "Published road width", "double"),
    optional("census_nearest_sidewalk_width_m", "Published representative sidewalk width", "double"),
    column("census_nearest_has_tram_track", "Whether tram tracks run along the nearest section", "boolean", missing),
    column("census_nearest_peak_hour_jst", "Start of highest published daytime hour, earliest if tied", "integer",
      { ...missing, minimum: 7, maximum: 18 }),
    optional("census_nearest_peak_hour_volume", "Bidirectional vehicles in the highest published daytime hour, 7–18 JST", "long"),
    column("census_nearest_hourly_json", "JSON array of 24 bidirectional hourly counts (00–23 JST), missing hours are null", "string", missing),
    count("municipal_parking_count", "Facilities within the circle, among the four audited municipal lots"),
    count("municipal_parking_capacity", "Combined fiscal-year capacity including bus spaces"),
    count("municipal_parking_annual_usage", "Combined fiscal-year vehicle entries including buses"),
    optional("municipal_parking_nearest_distance_m", "Straight-line distance to nearest facility in the four-lot inventory", "double"),
    column("municipal_parking_scope_note", "Denominator and population of the parking statistics", "string", { constant: MUNICIPAL_PARKING_SCOPE }),
    column("coordinate_precision", "Precision classification of the camera reference point", "string", { enum: CoordinatePrecision }),
    column("source_versions_json", "JSON object identifying the source snapshots and coverage"),
  ], urbanVersion),
};

export type StaticFeatureTable = keyof typeof STATIC_FEATURE_TABLES;
export type MeshFeatureTable = keyof typeof MESH_FEATURE_TABLES;
