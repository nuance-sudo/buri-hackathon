import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { jsonSchema, sparkSchema, TABLES } from "../src/contracts/schemas.js";
import { MUNICIPAL_PARKING_SCOPE, STATIC_FEATURE_TABLES, URBAN_TABLE } from "../src/contracts/static-features.js";
import { buildUrbanStructure, clipSegmentLength, joinUrbanStructureAsOf, loadUrbanInputs } from "../src/static-features/urban-structure/features.js";

const fixture = resolve("data/fixtures/synthetic/urban-structure");
const inputs = loadUrbanInputs(fixture);
const table = STATIC_FEATURE_TABLES[URBAN_TABLE];
const rows = buildUrbanStructure(inputs);

describe("urban structure extension", () => {
  it("inherits the static version columns without changing the delivery contract", () => {
    expect(Object.keys(TABLES)).toHaveLength(12);
    expect(Object.keys(TABLES)).not.toContain(URBAN_TABLE);
    const json = jsonSchema(table);
    const spark = sparkSchema(table);
    expect(json["x-schema-version"]).toBe("1.0.0");
    expect(json["x-primary-key"]).toEqual(["location_id", "radius_m", "stat_reference_date"]);
    expect(json.properties.radius_m.enum).toEqual([250, 500]);
    expect(json.properties.census_survey_year.enum).toEqual([2021]);
    expect(json.properties.published_at_jst.pattern).toBe(String.raw`\+09:00$`);
    expect(json.properties.census_nearest_section_id.anyOf).toContainEqual({ type: "null" });
    expect(spark.fields.slice(-9)).toEqual(sparkSchema(STATIC_FEATURE_TABLES.gold_location_mesh_features).fields.slice(-9));
    expect(spark.fields.find(({ name }) => name === "census_nearest_has_tram_track"))
      .toMatchObject({ nullable: true, type: "boolean" });
    expect(spark.fields.filter(({ name }) => table.primaryKey.includes(name)).every(({ nullable }) => !nullable)).toBe(true);
    expect(() => buildUrbanStructure({ ...inputs, manifest: { ...inputs.manifest, published_at_jst: "2025-02-01T00:00:00Z" } }))
      .toThrow(/JST/);
  });

  it("clips crossing, tangent, outside and zero-length segments", () => {
    expect(clipSegmentLength([-1000, 0], [1000, 0], 250)).toBe(500);
    expect(clipSegmentLength([-1000, 300], [1000, 300], 500)).toBeCloseTo(800, 9);
    expect(clipSegmentLength([-1000, 250], [1000, 250], 250)).toBe(0);
    expect(clipSegmentLength([251, 0], [500, 0], 250)).toBe(0);
    expect(clipSegmentLength([20, 20], [20, 20], 250)).toBe(0);
  });

  it("deduplicates POIs and aggregates roads, census and four municipal facilities per radius", () => {
    const [near, wide] = rows.filter((row) => row.location_id === "synthetic-center");
    expect(near).toMatchObject({
      poi_total_count: 2, poi_food_drink_count: 1, poi_public_culture_count: 1, poi_retail_count: 0, poi_deduplicated_count: 2,
      census_matched_section_count: 1, census_observed_section_count: 1,
      census_nearest_section_id: "section-a", census_nearest_observed: true,
      census_nearest_has_tram_track: true, census_nearest_sidewalk_width_m: 2.5,
      census_nearest_peak_hour_jst: 8, census_nearest_peak_hour_volume: 28,
      municipal_parking_count: 1, municipal_parking_capacity: 10, municipal_parking_annual_usage: 1000,
      municipal_parking_scope_note: MUNICIPAL_PARKING_SCOPE,
    });
    expect(wide).toMatchObject({
      poi_total_count: 4, poi_food_drink_count: 1, poi_public_culture_count: 2, poi_retail_count: 1, poi_deduplicated_count: 2,
      census_matched_section_count: 3, census_observed_section_count: 1,
      municipal_parking_count: 3, municipal_parking_capacity: 60, municipal_parking_annual_usage: 6000,
    });
    expect(near.road_total_length_m).toBeCloseTo(750);
    expect(near.road_density_km_per_km2).toBeCloseTo(750 * 1000 / (Math.PI * 250 ** 2));
    expect(near.road_pedestrian_ratio).toBeCloseTo(1 / 3);
    expect(wide.road_total_length_m).toBeCloseTo(2220);
    expect(JSON.parse(wide.road_length_by_class_json)).toEqual({ footway: 420, primary: 1000, secondary: 800 });
    expect(near.municipal_parking_nearest_distance_m).toBeCloseTo(50);
    expect(JSON.parse(near.census_nearest_hourly_json!)[0]).toBeNull();
    expect(rows.find((row) => row.location_id === "synthetic-east")).toMatchObject({
      census_nearest_volume_status: "not_r3_observed", census_nearest_observed: false,
      census_nearest_observation_hours: null, census_nearest_peak_hour_jst: 16,
      census_nearest_peak_hour_volume: 25, census_nearest_sidewalk_width_m: 0,
    });
    const outside = rows.find((row) => row.location_id === "synthetic-outside")!;
    expect(outside).toMatchObject({ road_pedestrian_ratio: null, poi_total_count: 0, municipal_parking_count: 0 });
    expect(outside.municipal_parking_nearest_distance_m).toBeGreaterThan(500);
    expect(buildUrbanStructure({ ...inputs, census: [] })[0]).toMatchObject({
      census_matched_section_count: 0, census_nearest_section_id: null, census_nearest_distance_m: null,
    });
    expect(buildUrbanStructure(inputs)).toEqual(rows);
    expect(new Set(rows.map((row) => table.primaryKey.map((key) => row[key as keyof typeof row]).join("/"))).size)
      .toBe(rows.length);
  });

  it("left-joins at the publication microsecond and respects validity and statistical dates", () => {
    const before = "2025-02-01T00:00:00.000001+09:00";
    const boundary = "2025-02-01T00:00:00.000002+09:00";
    const targets = [before, boundary].map((as_of_at_jst) => ({
      location_id: "synthetic-center", as_of_at_jst, target_at_jst: "2025-02-02T00:00:00+09:00",
    }));
    const [early, available, missing] = joinUrbanStructureAsOf([...targets, { ...targets[1], location_id: "unknown" }], rows, 500);
    expect(early).toEqual({ ...targets[0], urban_structure: null });
    expect(available.urban_structure?.radius_m).toBe(500);
    expect(missing.urban_structure).toBeNull();
    const historical = { ...available.urban_structure!, stat_reference_date: "2024-01-01", valid_from_date: "2024-01-01",
      published_at_jst: "2024-02-01T00:00:00+09:00" };
    expect(joinUrbanStructureAsOf(targets, [...rows, historical], 500).map((row) => row.urban_structure?.stat_reference_date))
      .toEqual(["2024-01-01", "2025-01-01"]);
    for (const patch of [{ valid_until_date: "2025-02-01" }, { stat_reference_date: "2025-02-02" }]) {
      expect(joinUrbanStructureAsOf([targets[1]], [{ ...available.urban_structure!, ...patch }], 500)[0].urban_structure).toBeNull();
    }
    expect(() => joinUrbanStructureAsOf(targets, [...rows, ...rows], 500)).toThrow(/Duplicate/);
  });
});
