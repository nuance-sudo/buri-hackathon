import { existsSync } from "node:fs";
import { join } from "node:path";
import { csvRows } from "../../adapters/normalization.js";
import { checkRow } from "../../adapters/row-contract.js";
import { readJson } from "../../adapters/storage.js";
import { provenanceKey } from "../../adapters/table-repository.js";
import { CRS } from "../../contracts/constants.js";
import { RADII_M, MUNICIPAL_PARKING_SCOPE, STATIC_FEATURE_TABLES, URBAN_TABLE } from "../../contracts/static-features.js";
import type { RadiusM } from "../../contracts/static-features.js";
import { selectLocationVersionsAsOf } from "../features.js";
import type { ReferenceLocation } from "../features.js";
import { metersPerDegree } from "../geometry.js";
import type { Point } from "../geometry.js";

interface Located { id: string; longitude: number; latitude: number }
export interface Place extends Located {
  group: "food_drink" | "retail" | "public_culture" | "other";
  nameKey: number | null;
  confidence: number | null;
}
export interface Road { id: string; roadClass: string; coordinates: Point[] }
export interface CensusSection extends Located {
  observed: boolean | null;
  volumeStatus: "r3_local_observed" | "r3_observed_elsewhere" | "not_r3_observed" | null;
  observationHours: 12 | 24 | null;
  volume12h: number | null;
  volume24h: number | null;
  congestion: number | null;
  lanes: number | null;
  roadWidth: number | null;
  sidewalkWidth: number | null;
  tram: boolean | null;
  hourly: (number | null)[] | null;
}
export interface Parking extends Located { capacity: number; annualUsage: number }
export interface UrbanManifest {
  stat_reference_date: string;
  published_at_jst: string;
  valid_from_date: string;
  valid_until_date: string | null;
  data_classification: "estimated" | "synthetic_fixture";
  source_id: string;
  dataset_version: string;
  fetched_at_jst: string;
  overture_release: string;
  source_versions: Record<string, string | number>;
}
export interface UrbanInputs {
  manifest: UrbanManifest;
  cameras: ReferenceLocation[];
  places: Place[];
  roads: Road[];
  census: CensusSection[];
  parking: Parking[];
}

const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const pedestrianClasses = new Set(["footway", "pedestrian", "steps", "path"]);

function distance(a: Located, b: Located) {
  const { xScale, yScale } = metersPerDegree(a.latitude);
  return Math.hypot((b.longitude - a.longitude) * xScale, (b.latitude - a.latitude) * yScale);
}

function removeDuplicatePlaces(places: Place[]) {
  const ranked = [...places].sort((a, b) => (b.confidence ?? -1) - (a.confidence ?? -1) ||
    order(a.id, b.id) || a.longitude - b.longitude || a.latitude - b.latitude ||
    order(a.group, b.group) || (a.nameKey ?? -1) - (b.nameKey ?? -1));
  const seen = new Set<string>();
  const byName = new Map<number, Place[]>();
  return ranked.flatMap((place) => {
    const nearby = place.nameKey === null ? [] : byName.get(place.nameKey) ?? [];
    const discard = seen.has(place.id) || nearby.some((other) => other.group === place.group && distance(other, place) <= 15);
    seen.add(place.id);
    if (!discard && place.nameKey !== null) {
      nearby.push(place);
      byName.set(place.nameKey, nearby);
    }
    return [{ place, discard }];
  });
}

export function clipSegmentLength(start: Point, end: Point, radius: number) {
  const [x, y] = start;
  const dx = end[0] - x, dy = end[1] - y;
  const squaredLength = dx * dx + dy * dy;
  if (!squaredLength) return 0;
  const center = -(x * dx + y * dy) / squaredLength;
  const cross = x * dy - y * dx;
  const reach = radius * radius - cross * cross / squaredLength;
  if (reach <= 0) return 0;
  const half = Math.sqrt(reach / squaredLength);
  return Math.max(0, Math.min(1, center + half) - Math.max(0, center - half)) * Math.sqrt(squaredLength);
}

function roadMetrics(roads: (Road & { points: Point[] })[], radius: number) {
  const lengths = new Map<string, number>();
  let total = 0, pedestrian = 0;
  for (const road of roads) {
    let length = 0;
    for (let i = 1; i < road.points.length; i++) {
      length += clipSegmentLength(road.points[i - 1], road.points[i], radius);
    }
    if (!length) continue;
    lengths.set(road.roadClass, (lengths.get(road.roadClass) ?? 0) + length);
    total += length;
    if (pedestrianClasses.has(road.roadClass)) pedestrian += length;
  }
  const composition = [...lengths.keys()].sort(order)
    .map((key) => `${JSON.stringify(key)}:${lengths.get(key)!.toFixed(3)}`).join(",");
  return {
    road_total_length_m: total,
    road_density_km_per_km2: total * 1000 / (Math.PI * radius * radius),
    road_pedestrian_length_m: pedestrian,
    road_pedestrian_ratio: total > 0 ? pedestrian / total : null,
    road_length_by_class_json: `{${composition}}`,
  };
}

function daytimePeak(hourly: CensusSection["hourly"]) {
  let peakHour: number | null = null, peakVolume: number | null = null;
  for (let hour = 7; hour <= 18; hour++) {
    const volume = hourly?.[hour];
    if (volume != null && (peakVolume === null || volume > peakVolume)) {
      peakHour = hour;
      peakVolume = volume;
    }
  }
  return { census_nearest_peak_hour_jst: peakHour, census_nearest_peak_hour_volume: peakVolume };
}

function assertUnique(records: readonly { id: string }[]) {
  if (records.some((row) => !row.id) || new Set(records.map((row) => row.id)).size !== records.length) {
    throw new Error("Missing or duplicate urban input ID");
  }
}

export function buildUrbanStructure({ manifest, cameras, places, roads, census, parking }: UrbanInputs) {
  const { overture_release, source_versions, ...version } = manifest;
  if (!cameras.length || parking.length !== 4 || !overture_release || !version.source_id || !version.dataset_version ||
      version.valid_from_date < version.stat_reference_date ||
      version.published_at_jst.slice(0, 10) < version.stat_reference_date ||
      (version.valid_until_date !== null && version.valid_until_date <= version.valid_from_date)) {
    throw new Error("Invalid urban input coverage or snapshot metadata");
  }
  for (const records of [roads, census, parking, cameras.map((camera) => ({ id: camera.location_id }))]) assertUnique(records);
  const coords = [...cameras, ...places, ...census, ...parking].map((p) => [p.longitude, p.latitude] as const);
  if ([...coords, ...roads.flatMap((road) => road.coordinates)].some(([lon, lat]) =>
      !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) >= 90) ||
      roads.some((road) => road.coordinates.length < 2 || !/^[a-z][a-z0-9_]*$/.test(road.roadClass)) ||
      places.some((place) => !place.id || (place.confidence !== null &&
        !(place.confidence >= 0 && place.confidence <= 1))) ||
      census.some((section) => section.hourly !== null && (section.hourly.length !== 24 ||
        section.hourly.some((n) => n !== null && (!Number.isSafeInteger(n) || n < 0)))) ||
      parking.some((lot) => [lot.capacity, lot.annualUsage].some((n) => !Number.isSafeInteger(n) || n < 0))) {
    throw new Error("Invalid urban coordinate or input metric");
  }
  const pois = removeDuplicatePlaces(places);
  const sourceVersions = JSON.stringify(source_versions);
  const table = STATIC_FEATURE_TABLES[URBAN_TABLE];
  const rows = [...cameras].sort((a, b) => order(a.location_id, b.location_id)).flatMap((camera) => {
    const { xScale, yScale } = metersPerDegree(camera.latitude);
    const project = ([x, y]: Point): Point => [(x - camera.longitude) * xScale, (y - camera.latitude) * yScale];
    const locate = <T extends Located>(points: readonly T[]) => points.map((point) => ({
      point, distance: Math.hypot(...project([point.longitude, point.latitude])),
    }));
    const nearestFirst = <T extends Located>(points: readonly T[]) =>
      locate(points).sort((a, b) => a.distance - b.distance || order(a.point.id, b.point.id));
    const projectedRoads = roads.map((road) => ({ ...road, points: road.coordinates.map(project) }));
    const poiDistances = locate(pois.map(({ place }) => place));
    const sections = nearestFirst(census);
    const lots = nearestFirst(parking);
    const closest = sections[0]?.point;
    const hourly = closest?.hourly ?? null;
    return RADII_M.map((radius_m) => {
      const within = poiDistances.flatMap(({ point, distance: d }, i) => d <= radius_m && !pois[i].discard ? [point] : []);
      const sectionCircle = sections.filter((section) => section.distance <= radius_m);
      const lotCircle = lots.filter((lot) => lot.distance <= radius_m);
      return {
        location_id: camera.location_id, radius_m, overture_release,
        poi_total_count: within.length,
        poi_food_drink_count: within.filter((place) => place.group === "food_drink").length,
        poi_retail_count: within.filter((place) => place.group === "retail").length,
        poi_public_culture_count: within.filter((place) => place.group === "public_culture").length,
        poi_deduplicated_count: poiDistances.filter(({ distance: d }, i) => d <= radius_m && pois[i].discard).length,
        ...roadMetrics(projectedRoads, radius_m),
        census_survey_year: 2021,
        census_matched_section_count: sectionCircle.length,
        census_observed_section_count: sectionCircle.filter(({ point }) => point.observed === true).length,
        census_nearest_section_id: closest?.id ?? null,
        census_nearest_distance_m: sections[0]?.distance ?? null,
        census_nearest_observed: closest?.observed ?? null,
        census_nearest_volume_status: closest?.volumeStatus ?? null,
        census_nearest_observation_hours: closest?.observationHours ?? null,
        census_nearest_volume_12h: closest?.volume12h ?? null,
        census_nearest_volume_24h: closest?.volume24h ?? null,
        census_nearest_congestion_ratio: closest?.congestion ?? null,
        census_nearest_lanes: closest?.lanes ?? null,
        census_nearest_road_width_m: closest?.roadWidth ?? null,
        census_nearest_sidewalk_width_m: closest?.sidewalkWidth ?? null,
        census_nearest_has_tram_track: closest?.tram ?? null,
        ...daytimePeak(hourly),
        census_nearest_hourly_json: hourly === null ? null : JSON.stringify(hourly),
        municipal_parking_count: lotCircle.length,
        municipal_parking_capacity: lotCircle.reduce((sum, { point }) => sum + point.capacity, 0),
        municipal_parking_annual_usage: lotCircle.reduce((sum, { point }) => sum + point.annualUsage, 0),
        municipal_parking_nearest_distance_m: lots[0].distance,
        municipal_parking_scope_note: MUNICIPAL_PARKING_SCOPE,
        coordinate_precision: camera.coordinatePrecision, source_versions_json: sourceVersions,
        ...version, crs: CRS,
      };
    });
  });
  const provenance = new Map([[provenanceKey(version.source_id, version.dataset_version), version]]);
  for (const row of rows) {
    checkRow(table, row, provenance, undefined, (kind, field, reason) => {
      throw new Error(`${kind}: ${field}: ${reason}`);
    });
  }
  return rows;
}

export type UrbanRow = ReturnType<typeof buildUrbanStructure>[number];

export function joinUrbanStructureAsOf<T extends { location_id: string; as_of_at_jst: string }>(
  targets: readonly T[], features: readonly UrbanRow[], radius: RadiusM,
) {
  const selected = selectLocationVersionsAsOf(targets, features, radius);
  return targets.map((target, i) => ({ ...target, urban_structure: selected[i] }));
}

export function loadUrbanInputs(root: string): UrbanInputs {
  const { cameras, crs } = readJson<{ cameras: ReferenceLocation[]; crs: string }>(join(root, "locations.json"));
  if (crs !== CRS) throw new Error("Invalid location CRS");
  return {
    manifest: readJson(join(root, "manifest.json")),
    cameras,
    places: readJson(join(root, "places.json")),
    roads: readJson(join(root, "roads.json")),
    census: existsSync(join(root, "census.csv")) ? readCensusFixture(root) : readJson(join(root, "census.json")),
    parking: readJson<{ facilities: Parking[] }>(join(root, "parking.json")).facilities,
  };
}

function readCensusFixture(root: string): CensusSection[] {
  const [header, ...rows] = csvRows(join(root, "census.csv"), "utf8");
  return rows.filter((row) => row.length).map((row) => {
    if (row.length !== header.length) throw new Error("Invalid fixture census CSV field count");
    return Object.fromEntries(header.map((key, index) => [key, key === "id" ? row[index] : JSON.parse(row[index])])) as unknown as CensusSection;
  });
}
