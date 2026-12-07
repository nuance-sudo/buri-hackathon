import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { unzipSync } from "fflate";
import { readJson, sha256 } from "../adapters/storage.js";
import { CRS } from "../contracts/constants.js";
import { isIsoDate, isJstTimestamp } from "../contracts/dates.js";
import { CoordinatePrecision, DataClassification } from "../contracts/enums.js";
import { ALLOCATION_METHOD, RADII_M } from "../contracts/static-features.js";
import type { RadiusM } from "../contracts/static-features.js";
import { circleMeshes } from "./geometry.js";
import { descriptionValue, meshCount, readMeshKml } from "./kml.js";

interface MeshInput { file: string; member_suffix?: string }
interface Version {
  stat_reference_date: string;
  published_at_jst: string;
  valid_from_date: string;
  valid_until_date: string | null;
}
interface PopulationInput extends MeshInput, Version { stat_year_label: string }
const FACILITIES = ["commercial_walk", "commercial_market", "public_facility"] as const;
type LayerKind = "social_change" | typeof FACILITIES[number];
interface AuxiliaryInput extends MeshInput {
  kind: LayerKind;
  stat_reference_date: string;
  published_at_jst: string;
}
type Classification = typeof DataClassification.ESTIMATED | typeof DataClassification.SYNTHETIC_FIXTURE;
interface Manifest {
  source_id: string;
  dataset_version: string;
  data_classification: Classification;
  fetched_at_jst?: string;
  archives?: Record<string, { sha256: string; url: string }>;
  population: PopulationInput[];
  auxiliary: AuxiliaryInput[];
}

export interface ReferenceLocation {
  location_id: string;
  longitude: number;
  latitude: number;
  coordinatePrecision: CoordinatePrecision;
}
interface MetricCell {
  count: number | null;
  densityBand: string | null;
}
interface MeshValues {
  population_total: number | null;
  population_delta_r3_r7: number | null;
  social_change_net: number | null;
  commercial_walk_flag: boolean | null;
  commercial_market_flag: boolean | null;
  public_facility_flag: boolean | null;
}

function timestampKey(value: string) {
  if (!isJstTimestamp(value)) throw new Error(`Expected JST timestamp: ${value}`);
  const fraction = value.slice(19, -6).slice(1).padEnd(6, "0");
  return value.slice(0, 19) + "." + fraction;
}

export function filterAsOf<T extends Version>(versions: readonly T[], asOfAtJst: string): T[] {
  const timestamp = timestampKey(asOfAtJst);
  const date = asOfAtJst.slice(0, 10);
  return versions.filter((version) =>
    timestampKey(version.published_at_jst) <= timestamp && version.stat_reference_date <= date &&
    version.valid_from_date <= date && (version.valid_until_date === null || date < version.valid_until_date));
}

type LocationVersion = Version & { location_id: string; radius_m: RadiusM };
export function selectLocationVersionsAsOf<
  T extends { location_id: string; as_of_at_jst: string }, F extends LocationVersion,
>(targets: readonly T[], features: readonly F[], radiusM: RadiusM) {
  if (!RADII_M.includes(radiusM)) throw new Error(`Unsupported radius: ${radiusM}`);
  const byId = new Map<string, F[]>();
  for (const row of features) {
    if (row.radius_m !== radiusM) continue;
    const versions = byId.get(row.location_id) ?? [];
    versions.push(row);
    byId.set(row.location_id, versions);
  }
  for (const versions of byId.values()) {
    versions.sort((a, b) => b.stat_reference_date.localeCompare(a.stat_reference_date));
    if (versions.some((row, i) => row.stat_reference_date === versions[i - 1]?.stat_reference_date)) {
      throw new Error("Duplicate location/radius/statistical date");
    }
  }
  return targets.map((target) => filterAsOf(byId.get(target.location_id) ?? [], target.as_of_at_jst)[0] ?? null);
}

export function joinStaticFeaturesAsOf<
  T extends { location_id: string; as_of_at_jst: string }, F extends LocationVersion,
>(targets: readonly T[], features: readonly F[], radiusM: RadiusM) {
  const selected = selectLocationVersionsAsOf(targets, features, radiusM);
  return targets.map((target, i) => ({ ...target, mesh_features: selected[i] }));
}

function validateVersions(manifest: Manifest) {
  const dates = new Set<string>();
  const labels = new Set<string>();
  if (!manifest.population.length || !manifest.source_id || !manifest.dataset_version) throw new Error("Incomplete mesh manifest");
  for (const input of [...manifest.population, ...manifest.auxiliary]) {
    if (!input.file || basename(input.file) !== input.file || input.file.includes("\\") || input.file === ".." ||
        !isIsoDate(input.stat_reference_date) || !isJstTimestamp(input.published_at_jst) ||
        input.published_at_jst.slice(0, 10) < input.stat_reference_date) {
      throw new Error(`Invalid input path or statistical/publication dates: ${input.file}`);
    }
  }
  for (const population of manifest.population) {
    const { stat_reference_date: date, stat_year_label: label, valid_from_date: from, valid_until_date: until } = population;
    if (!isIsoDate(from) || from < date || (until !== null && (!isIsoDate(until) || until <= from)) ||
        !/^R[1-9]\d*$/.test(label) || dates.has(date) || labels.has(label)) {
      throw new Error(`Invalid or repeated population version: ${label}, ${date}`);
    }
    dates.add(date);
    labels.add(label);
  }
  for (const auxiliary of manifest.auxiliary) {
    if (auxiliary.kind !== "social_change" && !FACILITIES.includes(auxiliary.kind)) {
      throw new Error(`Unknown layer: ${auxiliary.kind}`);
    }
  }
}

function readInputs(manifest: Manifest, root: string) {
  const files = [...new Set([...manifest.population, ...manifest.auxiliary].map(({ file }) => file))];
  const archiveHashes = manifest.archives ?? {};
  let fetchedAt = manifest.fetched_at_jst;
  if (manifest.data_classification === DataClassification.ESTIMATED) {
    const receipts = readJson<{ file: string; url: string; sha256: string; fetched_at_jst: string }[]>(join(root, "sha256-ledger.json"));
    if (files.length !== Object.keys(archiveHashes).length) throw new Error("Expected a pinned receipt for each archive");
    fetchedAt = files.map((file) => {
      const pin = archiveHashes[file];
      const receipt = receipts.find((entry) => entry.file === file);
      if (!file.endsWith(".zip") || !pin || !receipt || receipt.url !== pin.url || receipt.sha256 !== pin.sha256 ||
          sha256(join(root, file)) !== pin.sha256) throw new Error(`Unverified source archive: ${file}`);
      return receipt.fetched_at_jst;
    }).sort((a, b) => timestampKey(a).localeCompare(timestampKey(b))).at(-1);
  } else if (manifest.data_classification !== DataClassification.SYNTHETIC_FIXTURE) {
    throw new Error("Unsupported classification");
  }
  if (!isJstTimestamp(fetchedAt)) throw new Error("Missing JST acquisition timestamp");
  const cache = new Map<string, Record<string, Uint8Array>>();
  function* read(input: MeshInput) {
    let members = cache.get(input.file);
    if (!members) {
      const bytes = readFileSync(join(root, input.file));
      members = input.file.endsWith(".zip") ? unzipSync(bytes, { filter: ({name}) => name.endsWith(".kml") })
        : { [input.file]: bytes };
      cache.set(input.file, members);
    }
    const selected = Object.keys(members).filter((name) => name.endsWith(input.member_suffix ?? ".kml")).sort();
    if (!selected.length) throw new Error(`No KML matches ${input.file}: ${input.member_suffix ?? "*"}`);
    for (const name of selected) yield* readMeshKml(new TextDecoder("utf-8", { fatal: true }).decode(members[name]));
  }
  return { fetchedAt, read };
}

export function buildStaticFeatures(manifestPath: string, inputRoot: string, locations: ReferenceLocation[]) {
  const manifest = readJson<Manifest>(manifestPath);
  validateVersions(manifest);
  const ids = new Set<string>();
  for (const location of locations) {
    if (!location.location_id || ids.has(location.location_id) || !Number.isFinite(location.longitude) ||
        !Number.isFinite(location.latitude) || location.longitude < 101 || location.longitude >= 179 ||
        location.latitude <= 1 || location.latitude >= 65 ||
        !Object.values(CoordinatePrecision).includes(location.coordinatePrecision) ||
        (manifest.data_classification === DataClassification.SYNTHETIC_FIXTURE) !==
          (location.coordinatePrecision === CoordinatePrecision.SYNTHETIC_REFERENCE)) {
      throw new Error(`Invalid or repeated location: ${location.location_id}`);
    }
    ids.add(location.location_id);
  }
  const { fetchedAt, read } = readInputs(manifest, inputRoot);
  const geography = new Map<string, { centerLongitude: number; centerLatitude: number }>();
  const population = manifest.population.map((input) => {
    const cells = new Map<string, MetricCell>();
    for (const { code, description, centerLongitude, centerLatitude } of read(input)) {
      const count = meshCount(descriptionValue(description, "P_1"));
      const densityBand = descriptionValue(description, `人口密度_${input.stat_year_label}`) || null;
      if ((count !== null && count < 0) || cells.has(code)) throw new Error(`Invalid or repeated population cell: ${code}`);
      const center = { centerLongitude, centerLatitude };
      geography.set(code, center);
      cells.set(code, { count, densityBand: count === null ? null : densityBand });
    }
    if (!cells.size) throw new Error(`Empty population layer: ${input.file}`);
    return { input, cells };
  }).sort((a, b) => a.input.stat_reference_date.localeCompare(b.input.stat_reference_date));
  const aux = manifest.auxiliary.map((input) => {
    const cells = new Map<string, number | boolean | null>();
    for (const { code, description, centerLongitude, centerLatitude } of read(input)) {
      geography.set(code, { centerLongitude, centerLatitude });
      if (input.kind === "social_change") {
        const negative = descriptionValue(description, "S_21_24_Z");
        const count = meshCount(negative ?? descriptionValue(description, "S_21_24"));
        if (cells.has(code) || (negative !== undefined && count !== null && count < 0)) {
          throw new Error(`Invalid or repeated net migration cell: ${code}`);
        }
        cells.set(code, negative !== undefined && count ? -count : count);
      } else {
        const membership = descriptionValue(description, "membership");
        if (membership !== undefined && membership !== "true" && membership !== "false") {
          throw new Error(`Invalid facility membership: ${membership}`);
        }
        cells.set(code, cells.get(code) === true || membership !== "false");
      }
    }
    if (!cells.size) throw new Error(`Empty auxiliary layer: ${input.file}`);
    return { input, cells };
  });
  const r3 = population.find(({ input }) => input.stat_year_label === "R3");
  const r7 = population.find(({ input }) => input.stat_year_label === "R7");
  const buffers = locations.slice().sort((a, b) => a.location_id.localeCompare(b.location_id, "en")).flatMap(
    (location) => RADII_M.map((radius) => ({
      location, radius, meshes: circleMeshes(location.longitude, location.latitude, radius),
    })),
  );

  const profiles = [];
  const features = [];
  for (const { input, cells } of population) {
    const { stat_year_label, stat_reference_date, published_at_jst, valid_from_date, valid_until_date } = input;
    const eligible = (candidate: Pick<Version, "stat_reference_date" | "published_at_jst">) =>
      candidate.stat_reference_date <= stat_reference_date &&
      timestampKey(candidate.published_at_jst) <= timestampKey(published_at_jst);
    const metadata = {
      stat_reference_date, published_at_jst, valid_from_date, valid_until_date, crs: CRS,
      data_classification: manifest.data_classification, source_id: manifest.source_id,
      dataset_version: manifest.dataset_version, fetched_at_jst: fetchedAt,
    };
    const eligibleAux = aux.filter(({ input }) => eligible(input));
    const social = eligibleAux.find(({ input }) => input.kind === "social_change");
    const facility = FACILITIES.map((kind) => eligibleAux.find(({ input }) => input.kind === kind));
    if (new Set(eligibleAux.map(({input}) => input.kind)).size !== eligibleAux.length) {
      throw new Error("Multiple eligible inputs for an auxiliary layer");
    }
    const hasDelta = r3 && r7 && eligible(r3.input) && eligible(r7.input);
    const profileCodes = new Set([...cells.keys(), ...eligibleAux.flatMap(({ cells }) => [...cells.keys()])]);
    const byMesh = new Map<string, MeshValues>();
    for (const code of [...profileCodes].sort()) {
      const value = cells.get(code);
      const r3Count = r3?.cells.get(code)?.count;
      const r7Count = r7?.cells.get(code)?.count;
      const values: MeshValues = {
        population_total: value?.count ?? null,
        population_delta_r3_r7: hasDelta && r3Count != null && r7Count != null ? r7Count - r3Count : null,
        social_change_net: (social?.cells.get(code) as number | null | undefined) ?? null,
        commercial_walk_flag: (facility[0]?.cells.get(code) as boolean | undefined) ?? null,
        commercial_market_flag: (facility[1]?.cells.get(code) as boolean | undefined) ?? null,
        public_facility_flag: (facility[2]?.cells.get(code) as boolean | undefined) ?? null,
      };
      byMesh.set(code, values);
      const { centerLongitude, centerLatitude } = geography.get(code)!;
      profiles.push({
        mesh_code_250m: code, center_longitude: centerLongitude, center_latitude: centerLatitude,
        stat_year_label, ...values, population_density_band: value?.densityBand ?? null, ...metadata,
      });
    }
    for (const { location, radius, meshes } of buffers) {
      const circleArea = Math.PI * radius ** 2;
      const ratio = (area: number) => Math.min(1, area / circleArea);
      const weighted = (name: "population_total" | "population_delta_r3_r7" | "social_change_net") => {
        let area = 0, count = 0, sum = 0;
        for (const mesh of meshes) {
          const value = byMesh.get(mesh.code)?.[name];
          if (value == null) continue;
          area += mesh.area;
          count++;
          sum += value * mesh.weight;
        }
        return { area, count, sum: count ? sum : null };
      };
      const facilityRatio = (name: "commercial_walk_flag" | "commercial_market_flag" | "public_facility_flag") => {
        const known = meshes.filter(({ code }) => byMesh.get(code)?.[name] != null);
        return known.length ? ratio(known.reduce((area, mesh) => area + (byMesh.get(mesh.code)?.[name] ? mesh.area : 0), 0)) : null;
      };
      const pop = weighted("population_total");
      const delta = weighted("population_delta_r3_r7");
      const migration = weighted("social_change_net");
      features.push({
        location_id: location.location_id, radius_m: radius, allocation_method: ALLOCATION_METHOD,
        intersecting_mesh_count: meshes.length, valid_mesh_count: pop.count, missing_mesh_count: meshes.length - pop.count,
        coverage_ratio: ratio(pop.area), population_weighted_sum: pop.sum,
        population_density_per_km2: pop.sum === null ? null : pop.sum * 1e6 / pop.area,
        population_delta_r3_r7_weighted_sum: delta.sum,
        population_delta_coverage_ratio: hasDelta ? ratio(delta.area) : null,
        social_change_net_weighted_sum: migration.sum,
        social_change_coverage_ratio: social ? ratio(migration.area) : null,
        commercial_walk_coverage_ratio: facilityRatio("commercial_walk_flag"),
        commercial_market_coverage_ratio: facilityRatio("commercial_market_flag"),
        public_facility_coverage_ratio: facilityRatio("public_facility_flag"),
        coordinate_precision: location.coordinatePrecision, ...metadata,
      });
    }
  }
  return { gold_mesh_profile: profiles, gold_location_mesh_features: features };
}
