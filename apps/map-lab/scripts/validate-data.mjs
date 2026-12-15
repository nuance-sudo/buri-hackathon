import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { renderCollection } from "../src/model.ts";

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i += 1; }
      else quoted = !quoted;
    } else if (char === "," && !quoted) { row.push(field); field = ""; }
    else if (char === "\n" && !quoted) { row.push(field.replace(/\r$/, "")); rows.push(row); row = []; field = ""; }
    else field += char;
  }
  assert.equal(quoted, false, "Unclosed CSV quote");
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

for (const dataset of ["synthetic", "sogawa", "district", "town"]) {
  const real = dataset !== "synthetic";
  const dataUrl = new URL(real ? `../public/data/${dataset}/` : "../public/data/", import.meta.url);
  const [data, manifest, surveyText] = await Promise.all([
    readFile(new URL("buildings.geojson", dataUrl), "utf8").then(JSON.parse),
    readFile(new URL("manifest.json", dataUrl), "utf8").then(JSON.parse),
    readFile(new URL("survey-template.csv", dataUrl), "utf8"),
  ]);
  const classification = real ? "real_building_pilot" : "synthetic_fixture";
  assert.equal(data.type, "FeatureCollection");
  assert.equal(data.features.length, manifest.feature_count);
  assert.equal(manifest.data_classification, classification);
  assert.equal(manifest.coordinate_reference_system, "EPSG:4326");
  assert.ok(Number.isFinite(manifest.rendering.fallback_height_m) && manifest.rendering.fallback_height_m > 0);
  const sources = new Map((manifest.sources ?? [manifest.source]).map((source) => [source.id, source]));
  const survey = parseCsv(surveyText);
  assert.equal(survey[0][0], "building_id");
  assert.ok(survey[0].includes("photo_ref") && survey[0].includes("survey_status"));
  const surveyIds = new Set(survey.slice(1).map((row) => row[0]));
  assert.equal(surveyIds.size, survey.length - 1, "Duplicate survey IDs");
  const ids = new Set(), footprintIds = new Set(), methods = new Set();
  let missing = 0;
  for (const feature of data.features) {
    const p = feature.properties;
    assert.equal(feature.type, "Feature");
    assert.equal(feature.id, p.building_id);
    assert.ok(!ids.has(p.building_id), "Duplicate building ID: " + p.building_id);
    ids.add(p.building_id);
    assert.equal(p.data_classification, classification);
    assert.ok(sources.has(p.source));
    assert.ok(p.source_feature_id);
    assert.ok(Object.hasOwn(manifest.height_methods, p.method));
    methods.add(p.method);
    assert.ok(!Object.hasOwn(p, "render_height_m"), "Display height must not overwrite source data");
    assert.ok(!Object.hasOwn(p, "render_height_is_fallback"));
    assert.ok(["Polygon", "MultiPolygon"].includes(feature.geometry.type));
    const polygons = feature.geometry.type === "Polygon" ? [feature.geometry.coordinates] : feature.geometry.coordinates;
    for (const polygon of polygons) for (const ring of polygon) {
      assert.ok(ring.length >= 4);
      assert.deepEqual(ring[0], ring.at(-1), "Unclosed ring: " + p.building_id);
      for (const [lon, lat] of ring) {
        assert.ok(Number.isFinite(lon) && lon >= -180 && lon <= 180);
        assert.ok(Number.isFinite(lat) && lat >= -90 && lat <= 90);
        if (real) {
          const [west, south, east, north] = manifest.bounds;
          assert.ok(lon >= west && lon <= east && lat >= south && lat <= north);
        }
      }
    }
    if (p.height_m === null) {
      missing += 1;
      assert.equal(p.method, "unknown");
      assert.equal(p.verification_status, "unconfirmed");
      assert.ok(surveyIds.has(p.building_id), "A missing height must appear in the survey template");
      if (real) {
        assert.equal(p.height_source_id, null, "Footprint provenance must not masquerade as height evidence");
        assert.equal(p.source_url, null);
      }
    } else {
      assert.ok(Number.isFinite(p.height_m) && p.height_m > 0);
      assert.notEqual(p.method, "unknown");
      if (dataset === "district" && p.method === "open_dataset") {
        assert.equal(p.source_url, p.footprint_source_url);
        assert.equal(p.height_source_id, p.footprint_source_id);
        assert.equal(p.verification_status, "needs_review");
      } else if (real) {
        assert.equal(p.method, "official_document");
        assert.ok(sources.has(p.height_source_id));
        assert.equal(p.source_url, sources.get(p.height_source_id).source_url);
        assert.ok(p.height_reference);
        assert.equal(typeof p.height_is_approximate, "boolean");
      }
    }
    if (p.method === "floors_estimate") {
      assert.ok(Number.isInteger(p.num_floors) && p.num_floors > 0);
      assert.ok(Number.isFinite(p.floor_height_m) && p.floor_height_m > 0);
      assert.equal(p.height_m, p.num_floors * p.floor_height_m);
    }
    if (real) {
      assert.ok(!footprintIds.has(p.source_feature_id), "Duplicate geometry assignment");
      footprintIds.add(p.source_feature_id);
      assert.ok(sources.has(p.footprint_source_id));
      assert.ok(p.footprint_match_status && p.footprint_match_note);
      assert.ok(Number.isInteger(p.footprint_source_version));
      if (dataset !== "town") assert.equal(p.osm_base_timestamp, manifest.osm_base_timestamp);
      assert.ok(Date.parse(p.footprint_element_updated_at) <= Date.parse(p.osm_base_timestamp ?? manifest.accessed_at));
      assert.ok(surveyIds.has(p.building_id));
      if (p.num_floors !== null) {
        assert.ok(Number.isInteger(p.num_floors) && p.num_floors > 0);
        assert.ok(sources.has(p.floors_source_id));
      }
      assert.equal(p.floor_height_m, null, "The first real pilot does not automatically convert floors to metres");
    }
  }
  assert.ok(missing > 0, "Retain a missing-height case to check fallback rendering");
  if (real) {
    assert.equal(manifest.license, "ODbL-1.0");
    assert.ok(manifest.attribution.includes("OpenStreetMap"));
    assert.ok(Date.parse(manifest.osm_base_timestamp ?? manifest.accessed_at) <= Date.parse(manifest.accessed_at));
    assert.equal(manifest.metrics.missing_heights, missing);
    assert.equal(manifest.metrics.documented_heights + (manifest.metrics.osm_only_heights ?? 0), ids.size - missing);
    assert.equal(manifest.metrics.field_measured_heights, 0);
    assert.ok(!methods.has("fixture_value"));
  } else {
    assert.deepEqual([...methods].sort(), ["fixture_value", "floors_estimate", "unknown"]);
  }
  const original = structuredClone(data);
  if (dataset === "town") {
    assert.equal(manifest.metrics.retained,21);
    assert.equal(manifest.zones.features.length,4);
    assert.ok(manifest.streets.features.length>0);
    assert.equal(ids.size,352);
    const view = renderCollection(data,6,3.5).features;
    for (const z of manifest.metrics.byZone) {
      const group = view.filter(f=>f.properties.zone===z.zone);
      assert.equal(group.length,z.total);
      assert.equal(group.filter(f=>f.properties.render_height_is_fallback).length,z.unknown);
      assert.equal(group.filter(f=>f.properties.render_method==="floors_estimate").length,z.eligible);
    }
  }
  if (dataset === "district") {
    const preview = renderCollection(data, 6, 3.5).features;
    const byId = id => preview.find(f => f.id === "osm-way-" + id).properties;
    assert.equal(byId(198235103).render_height_m, 35); // Dormy, 10 floors
    assert.equal(byId(199142931).render_height_is_fallback, true); // ambiguous hotel wing
    assert.equal(byId(199142931).candidate_height_m, 81);
    assert.equal(byId(198148142).render_height_is_fallback, true);
    assert.equal(byId(199142864).render_height_m, 27);
    assert.equal(byId(199142867).render_height_m, 22);
    assert.equal(byId(199142867).osm_num_floors, 5);
    assert.equal(byId(199142867).num_floors, 6);
    assert.equal(byId(1117992874).render_height_m, 52.42);
    assert.equal(byId(199752760).render_height_m, 57.21);
    assert.equal(preview.filter(f => f.properties.render_method === "floors_estimate").length, 24);
    assert.equal(preview.filter(f => f.properties.render_height_is_fallback).length, 32);
  }
  const rendered = renderCollection(data, manifest.rendering.fallback_height_m);
  assert.deepEqual(data, original, "Rendering must preserve original values and geometry");
  for (const [i, feature] of rendered.features.entries()) {
    const p = feature.properties, raw = data.features[i].properties;
    assert.equal(p.render_height_is_fallback, raw.height_m === null);
    assert.equal(p.render_height_m, raw.height_m ?? manifest.rendering.fallback_height_m);
    assert.equal(p.height_m, raw.height_m);
  }
  for (const row of survey.slice(1)) {
    assert.equal(row.length, survey[0].length, "Survey rows must match the header");
    assert.ok(ids.has(row[0]), "Survey ID is not in building data: " + row[0]);
  }
  console.log("Validated " + ids.size + " " + dataset + " buildings; " + missing + " null heights. Survey, provenance, geometry and fallback are consistent.");
}
