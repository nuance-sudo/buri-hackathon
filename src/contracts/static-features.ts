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

function featureTable(name: string, primaryKey: string[], columns: TableContract["columns"]): TableContract {
  return {
    name, layer: "gold", primaryKey, columns: [...columns, ...VERSION],
    classificationRule: "Estimated when derived from published statistics, or synthetic fixture.",
    allowedClassifications: [DataClassification.ESTIMATED, DataClassification.SYNTHETIC_FIXTURE],
  };
}

const nonnegative = { minimum: 0 };
const nullableRatio = { nullable: true, minimum: 0, maximum: 1 };
const missing = { nullable: true };

export const STATIC_FEATURE_TABLES = {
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

export type StaticFeatureTable = keyof typeof STATIC_FEATURE_TABLES;
