import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { SnapshotMetadata } from "../adapters/ports.js";
import { writeJson } from "../adapters/storage.js";
import type { Row } from "../adapters/storage.js";
import { validateGeojsonBundle } from "../adapters/fabric-bridge.js";

export function exportLayers(root: string, snapshot: SnapshotMetadata, tables: Record<string, Row[]>) {
  const { schema_version, timezone, crs, data_classification, notes } = snapshot;
  const metadata = { schema_version, timezone, crs, data_classification, notes, provenance: tables.dim_dataset_provenance };
  const directory = join(root, "geojson");
  mkdirSync(directory, { recursive: true });
  const coordinates = new Map(tables.dim_location.map(row => [row.location_id, [row.longitude, row.latitude]]));
  const point = (row: Row) => ({ type: "Point", coordinates: coordinates.get(row.location_id) });
  function layer(name: string, rows: Row[], geometry: (r: Row) => object) {
    writeJson(join(directory, name + ".geojson"), {
      type: "FeatureCollection", metadata,
      features: rows.map(properties => ({ type: "Feature", geometry: geometry(properties), properties })),
    });
  }
  layer("locations", tables.dim_location, point);
  layer("location_tram_access", tables.gold_location_tram_access, row => ({
    type: "LineString", coordinates: [coordinates.get(row.camera_location_id), coordinates.get(row.stop_location_id)],
  }));
  const cameras = tables.dim_location.filter(row => row.location_type === "camera");
  layer("pedestrian_summary", cameras.map(({ location_id, display_name, coordinate_precision, data_classification }) => {
    const hours = tables.fact_pedestrian_hourly.filter(r => r.location_id === location_id);
    const valid = hours.filter(r => r.passing_count !== null);
    const total = valid.reduce((sum, r) => sum + Number(r.passing_count), 0);
    return {
      location_id, display_name, coordinate_precision, valid_sample_count: valid.length,
      missing_sample_count: hours.length - valid.length, zero_sample_count: valid.filter(r => r.passing_count === 0).length,
      total_passing_count: valid.length ? total : null, average_passing_count: valid.length ? total / valid.length : null,
      latest_observed_date_jst: valid.map(r => String(r.observed_date_jst)).sort().at(-1) ?? null,
      data_classification: hours[0]?.data_classification ?? data_classification,
    };
  }), point);
  return validateGeojsonBundle(root, { ...snapshot, tables, bronze_receipt: [], delta_version: {} });
}
