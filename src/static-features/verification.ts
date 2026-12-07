import { join, resolve } from "node:path";
import { checkRow } from "../adapters/row-contract.js";
import { connect, readJson, select, sqlString, writeJson } from "../adapters/storage.js";
import type { Row } from "../adapters/storage.js";
import { provenanceKey } from "../adapters/table-repository.js";
import { RADII_M, MESH_FEATURE_TABLES } from "../contracts/static-features.js";
import type { ReferenceLocation } from "./features.js";
import { circleMeshes, metersPerDegree } from "./geometry.js";

export function primaryKey(row: Row, fields: readonly string[]) {
  return JSON.stringify(fields.map((field) => row[field]));
}

export function compareFeatureRows(expected: Map<string, Row>, candidate: Row[], fields: readonly string[]) {
  if (candidate.length !== expected.size) throw new Error("Unexpected row count");
  let maxError = 0;
  const keys = new Set<string>();
  for (const row of candidate) {
    const key = primaryKey(row, fields);
    const other = expected.get(key);
    if (!other || keys.has(key) || Object.keys(row).length !== Object.keys(other).length) {
      throw new Error(`Missing, duplicate, or invalid output row: ${key}`);
    }
    keys.add(key);
    for (const [name, value] of Object.entries(other)) {
      const actual = row[name];
      if (typeof value === "number" && typeof actual === "number") {
        const error = Math.abs(value - actual);
        if (!Number.isFinite(actual) || error > Math.max(1e-8, 1e-10 * Math.abs(value))) throw new Error(`Numeric mismatch for ${key}.${name}`);
        maxError = Math.max(maxError, error);
      } else if (value !== actual) throw new Error(`Value mismatch for ${key}.${name}`);
    }
  }
  return maxError;
}

function positionSensitivity(locations: ReferenceLocation[], features: Row[], profiles: Row[]) {
  const referenceDates = [...new Set(profiles.map((row) => String(row.stat_reference_date)))].sort();
  const latest = referenceDates.at(-1);
  const population = new Map(profiles.filter((row) => row.stat_reference_date === latest)
    .map((row) => [row.mesh_code_250m, row.population_total as number | null]));
  const positionShiftM = 25;
  const perturbations = [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]];
  const rows = [];
  let maxAreaErrorM2 = 0;
  for (const camera of locations) {
    const { longitude, latitude, location_id } = camera;
    const { xScale, yScale } = metersPerDegree(latitude);
    for (const radius of RADII_M) {
      const circleArea = Math.PI * radius ** 2;
      const stats = perturbations.map(([dx, dy]) => {
        const intersections = circleMeshes(longitude + dx * positionShiftM / xScale, latitude + dy * positionShiftM / yScale, radius);
        const fullArea = intersections.reduce((sum, mesh) => sum + mesh.area, 0);
        maxAreaErrorM2 = Math.max(maxAreaErrorM2, Math.abs(circleArea - fullArea));
        let area = 0, weighted = 0;
        for (const mesh of intersections) {
          const count = population.get(mesh.code);
          if (count == null) continue;
          area += mesh.area;
          weighted += count * mesh.weight;
        }
        return { coverage: Math.min(1, area / circleArea), weighted: area > 0 ? weighted : null };
      });
      const base = features.find((row) => row.location_id === location_id && row.stat_reference_date === latest && row.radius_m === radius);
      if (!base || base.coverage_ratio !== stats[0].coverage || base.population_weighted_sum !== stats[0].weighted) {
        throw new Error(`Population or coverage failed independent readback for ${location_id}, ${radius}`);
      }
      const weighted = stats.flatMap((row) => row.weighted === null ? [] : [row.weighted]);
      rows.push({
        location_id, radius_m: radius, coordinate_precision: camera.coordinatePrecision,
        coverage_min: Math.min(...stats.map((row) => row.coverage)),
        coverage_max: Math.max(...stats.map((row) => row.coverage)),
        weighted_population_min: weighted.length ? Math.min(...weighted) : null,
        weighted_population_max: weighted.length ? Math.max(...weighted) : null,
        population_supported_scenarios: weighted.length,
      });
    }
  }
  if (maxAreaErrorM2 > 1e-6) throw new Error(`Circle area is not conserved: ${maxAreaErrorM2} m²`);
  return { stat_reference_date: latest, positionShiftM, maxAreaErrorM2, rows };
}

export async function verifyReal(root: string, cameraMaster: string) {
  const gold = resolve(root, "gold");
  const { cameras } = readJson<{ cameras: ReferenceLocation[] }>(cameraMaster);
  const reports = [];
  const output: Record<string, Row[]> = {};
  const { db, close } = await connect([gold]);
  try {
    for (const table of Object.values(MESH_FEATURE_TABLES)) {
      const name = table.name;
      const rows = readJson<Row[]>(join(gold, `${name}.json`));
      const indexed = new Map<string, Row>();
      if (!rows.length) throw new Error(`Empty output: ${name}`);
      const source = rows[0];
      const provenance = new Map([[provenanceKey(source.source_id, source.dataset_version), source]]);
      for (const row of rows) {
        checkRow(table, row, provenance, undefined, (category, field, message) => {
          throw new Error(`${name}.${field} ${category}: ${message}`);
        });
        const key = primaryKey(row, table.primaryKey);
        if (indexed.has(key) || Object.keys(row).length !== table.columns.length) throw new Error(`Invalid row: ${name} ${key}`);
        indexed.set(key, row);
      }
      const python = readJson<Row[]>(join(root, "python", `${name}.json`));
      const parquet = await select(db, `SELECT * FROM read_parquet(${sqlString(join(gold, `${name}.parquet`))})`);
      reports.push({ table: name, rows: rows.length, duplicate_keys: 0,
        python_max_abs_error: compareFeatureRows(indexed, python, table.primaryKey),
        parquet_max_abs_error: compareFeatureRows(indexed, parquet, table.primaryKey) });
      output[name] = rows;
    }
  } finally {
    close();
  }
  const profiles = output.gold_mesh_profile;
  const features = output.gold_location_mesh_features;
  const dates = new Set(profiles.map((row) => row.stat_reference_date));
  if (cameras.length !== 27 || features.length !== cameras.length * dates.size * RADII_M.length) {
    throw new Error("Unexpected real coverage dimensions");
  }
  const keys = new Set(features.map((row) => primaryKey(row, MESH_FEATURE_TABLES.gold_location_mesh_features.primaryKey)));
  for (const date of dates) {
    for (const camera of cameras) {
      for (const radius of RADII_M) {
        if (!keys.has(JSON.stringify([camera.location_id, radius, date]))) throw new Error("Missing camera/radius/statistical date");
      }
    }
  }
  const sensitivity = positionSensitivity(cameras, features, profiles);
  writeJson(join(root, "quality-report.json"), { tables: reports, sensitivity });
  console.log(JSON.stringify({ tables: reports, max_area_error_m2: sensitivity.maxAreaErrorM2 }, null, 2));
}
