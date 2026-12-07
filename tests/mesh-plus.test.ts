import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { jsonSchema, sparkSchema, TABLES } from "../src/contracts/schemas.js";
import { STATIC_FEATURE_TABLES } from "../src/contracts/static-features.js";
import { buildStaticFeatures, filterAsOf, joinStaticFeaturesAsOf } from "../src/static-features/features.js";
import type { ReferenceLocation } from "../src/static-features/features.js";
import { circleMeshes, circleRectangleArea, meshFromRing } from "../src/static-features/geometry.js";
import { readMeshKml } from "../src/static-features/kml.js";

const fixture = "data/fixtures/synthetic/mesh-plus";
const locations = (JSON.parse(readFileSync(join(fixture, "locations.json"), "utf8")) as { cameras: ReferenceLocation[] }).cameras;
const build = () => buildStaticFeatures(join(fixture, "manifest.json"), fixture, locations);
const latestDate = "2025-06-30";

describe("MESH+ extension contract", () => {
  it("exports only the two extension tables and preserves the existing registry", () => {
    expect(Object.keys(TABLES)).toHaveLength(12);
    expect(TABLES).not.toHaveProperty("gold_mesh_profile");
    expect(TABLES).not.toHaveProperty("gold_location_mesh_features");
    for (const [table, key] of [
      [STATIC_FEATURE_TABLES.gold_mesh_profile, ["mesh_code_250m", "stat_reference_date"]],
      [STATIC_FEATURE_TABLES.gold_location_mesh_features, ["location_id", "radius_m", "stat_reference_date"]],
    ] as const) {
      const json = jsonSchema(table);
      const spark = sparkSchema(table);
      expect(json.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
      expect(json["x-primary-key"]).toEqual(key);
      expect(json.additionalProperties).toBe(false);
      expect(json.required).toEqual(spark.fields.map((field) => field.name));
      expect(json.properties.published_at_jst).toMatchObject({ format: "date-time", pattern: "\\+09:00$" });
      expect(spark.fields.find(({name}) => name === "published_at_jst")).toMatchObject({ type: "timestamp", nullable: false });
      expect(json.properties.valid_until_date).toMatchObject({ anyOf: [{ format: "date" }, { type: "null" }] });
      expect(spark.fields.filter(({name}) => key.some((column) => column === name)).every(({nullable}) => !nullable)).toBe(true);
    }
    expect(jsonSchema(STATIC_FEATURE_TABLES.gold_location_mesh_features).properties.radius_m.enum).toEqual([250, 500]);
    expect(jsonSchema(STATIC_FEATURE_TABLES.gold_mesh_profile).properties.population_total.anyOf)
      .toMatchObject([{ type: "integer", minimum: 0 }, { type: "null" }]);
  });
});

describe("MESH+ spatial features", () => {
  it("uses fixed 10-digit grid keys, rejects malformed geometry, and ignores point labels", () => {
    const r3 = readFileSync(join(fixture, "r3.kml"), "utf8");
    expect([...readMeshKml(r3)].map(({code}) => code)).toEqual([
      "6041000014", "6041000023", "6041000032", "6041000041",
    ]);
    expect(() => [...readMeshKml("<!DOCTYPE kml>" + r3)]).toThrow();
    expect(() => meshFromRing([[141, 40], [141.01, 40], [141.01, 40.01], [141, 40.01], [141, 40]])).toThrow();
    expect(() => meshFromRing([[141, 40], [141.003125, 40 + 1 / 480],
      [141, 40 + 1 / 480], [141.003125, 40], [141, 40]])).toThrow();
  });

  it("integrates a quarter circle and conserves the full area across the grid", () => {
    expect(circleRectangleArea(0, 0, 250, 250, 250)).toBeCloseTo(Math.PI * 250 ** 2 / 4, 8);
    expect(circleRectangleArea(250, 0, 500, 250, 250)).toBe(0);
    expect(circleRectangleArea(-50, -50, 50, 50, 250)).toBe(10000);
    for (const { longitude, latitude } of locations) {
      for (const radius of [250, 500]) {
        const intersections = circleMeshes(longitude, latitude, radius);
        expect(intersections.reduce((sum, mesh) => sum + mesh.area, 0)).toBeCloseTo(Math.PI * radius ** 2, 7);
        expect(intersections.every(({weight}) => weight > 0 && weight <= 1)).toBe(true);
      }
    }
  });

  it("retains recorded zero, suppression, signed change, source coverage, and repeatable natural keys", () => {
    const data = build();
    expect(build()).toEqual(data);
    expect(data.gold_mesh_profile).toHaveLength(8);
    const profiles = data.gold_mesh_profile.filter((row) => row.stat_reference_date === latestDate);
    expect(profiles.find((row) => row.mesh_code_250m === "6041000023")).toMatchObject({
      population_total: 0, population_delta_r3_r7: -25, social_change_net: -7, commercial_walk_flag: false,
    });
    expect(profiles.find((row) => row.mesh_code_250m === "6041000032")).toMatchObject({
      population_total: null, population_density_band: null, population_delta_r3_r7: null, social_change_net: null,
    });
    expect(data.gold_mesh_profile.filter(({stat_year_label}) => stat_year_label === "R3").every(
      (row) => row.social_change_net === null && row.commercial_walk_flag === null && row.population_delta_r3_r7 === null,
    )).toBe(true);
    const features = data.gold_location_mesh_features;
    expect(features).toHaveLength(12);
    for (const name of Object.keys(data) as (keyof typeof data)[]) {
      const keys = data[name].map((row) => JSON.stringify(STATIC_FEATURE_TABLES[name].primaryKey
        .map((column) => (row as Record<string, unknown>)[column])));
      expect(new Set(keys).size).toBe(keys.length);
    }
    const center = features.find((row) => row.location_id === "synthetic-center" && row.radius_m === 250 &&
      row.stat_reference_date === latestDate)!;
    const intersections = new Map(circleMeshes(locations[0].longitude, locations[0].latitude, 250).map(
      (mesh) => [mesh.code, mesh.weight],
    ));
    expect(center.valid_mesh_count).toBe(3);
    expect(center.missing_mesh_count).toBe(center.intersecting_mesh_count - 3);
    expect(center.population_weighted_sum).toBeCloseTo(150 * intersections.get("6041000014")! +
      50 * intersections.get("6041000041")!, 10);
    expect(center.social_change_net_weighted_sum).toBeCloseTo(13 * intersections.get("6041000014")! -
      7 * intersections.get("6041000023")!, 10);
    expect(center.coverage_ratio).toBeGreaterThan(0);
    expect(center.coverage_ratio).toBeLessThan(1);
    expect(center.population_density_per_km2).toBeCloseTo(center.population_weighted_sum! /
      (center.coverage_ratio * Math.PI * 250 ** 2 / 1e6), 9);
    expect(features.find(({ location_id }) => location_id === "synthetic-outside")).toMatchObject({
      coverage_ratio: 0, valid_mesh_count: 0, population_weighted_sum: null,
      population_density_per_km2: null, commercial_walk_coverage_ratio: null,
    });
  });

  it("preserves the D/E cohort and excludes future publication, reference dates and expired validity", () => {
    const rows = build().gold_location_mesh_features;
    const before = "2025-09-01T00:00:00.000001+09:00";
    const exact = "2025-09-01T00:00:00.000002+09:00";
    const targets = [
      { location_id: "synthetic-center", target_at_jst: "2025-09-02T12:00:00+09:00", as_of_at_jst: before, observed: 1 },
      { location_id: "synthetic-center", target_at_jst: "2025-09-02T12:00:00+09:00", as_of_at_jst: exact, observed: 1 },
      { location_id: "unmatched", target_at_jst: "2025-09-02T12:00:00+09:00", as_of_at_jst: exact, observed: 0 },
    ];
    const joined = joinStaticFeaturesAsOf(targets, rows, 500);
    expect(joined.map(({ mesh_features: _, ...target }) => target)).toEqual(targets);
    expect(joined.map(({ mesh_features }) => mesh_features?.stat_reference_date)).toEqual(["2021-06-30", latestDate, undefined]);
    expect(joined[1].mesh_features?.radius_m).toBe(500);
    const row = joined[1].mesh_features!;
    expect(filterAsOf([{ ...row, stat_reference_date: "2025-09-02" }], exact)).toEqual([]);
    expect(filterAsOf([{ ...row, valid_from_date: "2025-09-02" }], exact)).toEqual([]);
    expect(filterAsOf([{ ...row, valid_until_date: "2025-09-01" }], exact)).toEqual([]);
    expect(() => filterAsOf(rows, "2025-09-01T00:00:00Z")).toThrow("JST");
    expect(() => joinStaticFeaturesAsOf(targets, [...rows, row], 500)).toThrow("Duplicate");
  });
});
