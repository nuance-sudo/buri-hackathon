import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";

const read = path => readFileSync(new URL("../../" + path, import.meta.url));

// The display model deliberately omits the survey fields and never updates them.
export function cityAsset() {
  const { buildings, roads } = JSON.parse(gunzipSync(read("data/map-lab/pulse.json.gz")));
  const reviewed = new Map();
  for (const area of ["district", "town"]) {
    const { features } = JSON.parse(read("apps/map-lab/public/data/" + area + "/buildings.geojson"));
    for (const f of features) reviewed.set(f.id, f);
  }
  const features = buildings.map(([kind, key, , , , levels, height, coordinates]) => {
    const id = "osm-" + kind + "-" + key;
    const prior = reviewed.get(id);
    if (prior && JSON.stringify(prior.geometry.coordinates) !== JSON.stringify(coordinates)) {
      throw new Error("Review changed footprint " + id);
    }
    reviewed.delete(id);
    const p = prior?.properties;
    const meters = p ? p.height_m : Number(height);
    const floors = p ? (p.estimate_blocked ? null : p.num_floors) : Number(levels);
    // Preserve differences at street scale, compress tall buildings under the pulse markers.
    const inferred = meters || floors * 3.5 || 6;
    const h = Math.min(32, Math.round(inferred * 7) / 10);
    if (!Number.isFinite(h) || h <= 0) throw new Error("Invalid display height " + id);
    return { type: "Feature", properties: { h }, geometry: { type: "Polygon", coordinates } };
  });
  if (reviewed.size) throw new Error("Missing reviewed buildings");
  for (const [, kind, geometry] of roads) {
    const major = /^(primary|secondary|tertiary|trunk)$/.test(kind);
    features.push({ type: "Feature", properties: { major }, geometry });
  }
  for (const { kind, geometry } of JSON.parse(read("data/map-lab/landscape.json"))) {
    features.push({ type: "Feature", properties: { kind }, geometry });
  }
  const source = JSON.stringify({ type: "FeatureCollection", features });
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 12);
  return { fileName: "assets/toyama-city-" + hash + ".json", source };
}
