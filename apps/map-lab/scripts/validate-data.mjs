import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { renderCollection } from "../src/model.ts";

const dataUrl = new URL("../public/data/", import.meta.url);
const [data, manifest, survey] = await Promise.all([
  readFile(new URL("buildings.geojson", dataUrl), "utf8").then(JSON.parse),
  readFile(new URL("manifest.json", dataUrl), "utf8").then(JSON.parse),
  readFile(new URL("survey-template.csv", dataUrl), "utf8"),
]);

assert.equal(data.type, "FeatureCollection");
assert.equal(data.features.length, manifest.feature_count);
assert.equal(manifest.data_classification, "synthetic_fixture");
assert.equal(manifest.coordinate_reference_system, "EPSG:4326");
assert.ok(Number.isFinite(manifest.rendering.fallback_height_m) && manifest.rendering.fallback_height_m > 0);
const ids = new Set();
let missing = 0;
const methods = new Set();
for (const feature of data.features) {
  const property = feature.properties;
  assert.equal(feature.type, "Feature");
  assert.equal(feature.id, property.building_id);
  assert.ok(!ids.has(property.building_id), `Duplicate building ID: ${property.building_id}`);
  ids.add(property.building_id);
  assert.equal(property.data_classification, "synthetic_fixture");
  assert.equal(property.source, manifest.source.id);
  assert.ok(property.source_feature_id);
  assert.ok(Object.hasOwn(manifest.height_methods, property.method));
  methods.add(property.method);
  assert.ok(!Object.hasOwn(property, "render_height_m"), "Display height must not overwrite the source fixture");
  assert.ok(!Object.hasOwn(property, "render_height_is_fallback"));
  assert.equal(feature.geometry.type, "Polygon");
  for (const ring of feature.geometry.coordinates) {
    assert.ok(ring.length >= 4);
    assert.deepEqual(ring[0], ring.at(-1), `Unclosed ring: ${property.building_id}`);
    for (const [longitude, latitude] of ring) {
      assert.ok(Number.isFinite(longitude) && longitude >= -180 && longitude <= 180);
      assert.ok(Number.isFinite(latitude) && latitude >= -90 && latitude <= 90);
    }
  }
  if (property.height_m === null) {
    missing += 1;
    assert.equal(property.method, "unknown");
    assert.equal(property.verification_status, "unconfirmed");
    assert.ok(survey.split("\n").some((row) => row.startsWith(`${property.building_id},`)), "Missing building must appear in the survey template");
  } else {
    assert.ok(Number.isFinite(property.height_m) && property.height_m > 0);
    assert.notEqual(property.method, "unknown");
  }
  if (property.method === "floors_estimate") {
    assert.ok(Number.isInteger(property.num_floors) && property.num_floors > 0);
    assert.ok(Number.isFinite(property.floor_height_m) && property.floor_height_m > 0);
    assert.equal(property.height_m, property.num_floors * property.floor_height_m);
  }
}
assert.deepEqual([...methods].sort(), ["fixture_value", "floors_estimate", "unknown"]);
assert.ok(missing > 0, "Keep a null-height fixture to verify missing-data rendering");
assert.ok(survey.startsWith("building_id,"));
assert.ok(survey.includes("photo_ref") && survey.includes("survey_status"));
const original = structuredClone(data);
const rendered = renderCollection(data, manifest.rendering.fallback_height_m);
assert.deepEqual(data, original, "Rendering must preserve the original data");
for (const feature of rendered.features) {
  if (feature.properties.render_height_is_fallback) {
    assert.equal(feature.properties.height_m, null);
    assert.equal(feature.properties.render_height_m, manifest.rendering.fallback_height_m);
  }
}
const surveyRows = survey.trim().split("\n").map((row) => row.split(","));
for (const row of surveyRows.slice(1)) {
  assert.equal(row.length, surveyRows[0].length, "Survey rows must match the header");
  assert.ok(ids.has(row[0]), `Survey ID is not in the building data: ${row[0]}`);
}
console.log(`Validated ${ids.size} synthetic buildings; ${missing} height remains null. Survey IDs and provenance are consistent.`);
