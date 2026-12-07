import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { readJson, sha256, writeJson } from "../../adapters/storage.js";
import type { ReferenceLocation } from "../features.js";
import { normalizeCensus } from "./census.js";
import type { Parking, UrbanManifest } from "./features.js";
import { assertOvertureCoverage, download, extractOverture, jstNow, loadOverture, RELEASE } from "./overture.js";

export const ARTIFACTS = ".artifacts/issue-33";
export const REAL_INPUTS = join(ARTIFACTS, "input");
const CENSUS = join(ARTIFACTS, "bronze/road-census");
const OVERTURE = join(ARTIFACTS, "bronze/overture");
const CAMERA_MASTER = "data/reference/toyama_ai_camera_locations.json";
const CENSUS_MASTER = "data/reference/toyama_road_census_r3_central.json";
const PARKING_MASTER = "data/reference/toyama_municipal_parking_r6.json";
const CENSUS_FILES = {
  "kasyo16.csv": "051adcf16741663bf37662b1fa7e42241439e918246676df8af4d9465c091f29",
  "zkntrf16.csv": "598a45bf2dfc6a7727be2849fc6f51199737592390e2bd797e5a73e44699abef",
};

interface Receipt {
  file: string;
  url: string;
  fetched_at_jst: string;
  last_modified: string | null;
  sha256: string;
  bytes: number;
}

function checkReceipts(root: string, pins: Record<string, string>) {
  const ledger = join(root, "sha256-ledger.json");
  const stored = existsSync(ledger) ? readJson<Receipt[]>(ledger) : [];
  return Object.entries(pins).flatMap(([file, digest]) => {
    const path = join(root, file);
    const old = stored.find((receipt) => receipt.file === file);
    return old && old.sha256 === digest && existsSync(path) && sha256(path) === digest ? [old] : [];
  });
}

async function fetchCensus() {
  mkdirSync(CENSUS, { recursive: true });
  const receipts = checkReceipts(CENSUS, CENSUS_FILES);
  let requested = false;
  for (const [file, expected] of Object.entries(CENSUS_FILES)) {
    if (receipts.some((receipt) => receipt.file === file)) continue;
    if (requested) await setTimeout(2000);
    requested = true;
    const url = `https://www.mlit.go.jp/road/census/r3/data/csv/${file}`;
    const { bytes, last_modified } = await download(url);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== expected) throw new Error(`Review updated MLIT bytes for ${file} (${digest})`);
    writeFileSync(join(CENSUS, file), bytes);
    receipts.push({ file, url, sha256: digest, bytes: bytes.length, last_modified, fetched_at_jst: jstNow() });
    const pending = join(CENSUS, `sha256-ledger.${process.pid}.json`);
    writeJson(pending, receipts);
    renameSync(pending, join(CENSUS, "sha256-ledger.json"));
  }
  return receipts;
}

export async function fetchSources() {
  const { cameras } = readJson<{ cameras: ReferenceLocation[] }>(CAMERA_MASTER);
  assertOvertureCoverage(cameras);
  mkdirSync(OVERTURE, { recursive: true });
  const census = await fetchCensus();
  const overture = await extractOverture(OVERTURE, process.env.URBAN_DUCKDB_EXTENSION_DIRECTORY);
  return { census, overture };
}

export async function prepareRealInputs(output: string) {
  const cameras = readJson<{ crs: string; cameras: (ReferenceLocation & { coordinateSourceFetchedAt: string })[] }>(CAMERA_MASTER);
  if (cameras.crs !== "EPSG:4326" || cameras.cameras.length !== 27) throw new Error("Expected 27 WGS84 cameras");
  assertOvertureCoverage(cameras.cameras);
  const receipts = checkReceipts(CENSUS, CENSUS_FILES);
  if (receipts.length !== Object.keys(CENSUS_FILES).length) throw new Error("Run urban-structure:fetch before preparing inputs");
  const { places, roads, receipt } = await loadOverture(OVERTURE);
  const parking = readJson<{
    crs: string; fiscalYear: number; sourceFetchedAt: string;
    facilities: (Parking & { coordinateSourceFetchedAt: string })[];
  }>(PARKING_MASTER);
  const census = normalizeCensus(CENSUS, CENSUS_MASTER);
  const censusReference = readJson<{ sections: { coordinateSourceFetchedAt: string }[] }>(CENSUS_MASTER);
  if (parking.crs !== "EPSG:4326" || parking.fiscalYear !== 2024 ||
      parking.facilities.reduce((sum, row) => sum + row.annualUsage, 0) !== 473475 ||
      parking.facilities.reduce((sum, row) => sum + row.capacity, 0) !== 1306) {
    throw new Error("Unexpected R6 municipal parking figures");
  }
  const fetchedAt = [
    receipt.extracted_at_jst, ...receipts.map((row) => row.fetched_at_jst), parking.sourceFetchedAt,
    ...cameras.cameras.map((row) => row.coordinateSourceFetchedAt),
    ...parking.facilities.map((row) => row.coordinateSourceFetchedAt),
    ...censusReference.sections.map((row) => row.coordinateSourceFetchedAt),
  ].map((value) => new Date(value).getTime()).reduce((latest, current) => Math.max(latest, current), 0);
  const localTime = new Date(fetchedAt + 9 * 3600_000).toISOString();
  const milliseconds = localTime.slice(20, 23);
  const fraction = milliseconds === "000" ? "" : `.${milliseconds}000`;
  const verifiedAt = localTime.slice(0, 19) + fraction + "+09:00";
  const versionHash = createHash("sha256");
  for (const source of [PARKING_MASTER, CENSUS_MASTER, CAMERA_MASTER]) versionHash.update(readFileSync(source));
  for (const digest of [...Object.values(CENSUS_FILES), receipt.index_sha256, ...Object.values(receipt.tables).map((part) => part.sha256)]) {
    versionHash.update(digest);
  }
  const manifest: UrbanManifest = {
    stat_reference_date: RELEASE.slice(0, 10),
    published_at_jst: verifiedAt, fetched_at_jst: verifiedAt,
    valid_from_date: RELEASE.slice(0, 10), valid_until_date: null,
    data_classification: "estimated", source_id: "toyama_urban_structure",
    dataset_version: `issue-33-v1-${versionHash.digest("hex").slice(0, 16)}`, overture_release: RELEASE,
    source_versions: {
      places: RELEASE, transportation: RELEASE, road_census: "R3-2021", municipal_parking: "R6-2024",
      census_toyama_sections: census.summary.sections, census_matched_sections: census.summary.matched,
      census_local_observed_sections: census.summary.observed_local_matched,
    },
  };

  copyFileSync(CAMERA_MASTER, join(output, "locations.json"));
  for (const [name, content] of Object.entries({
    manifest, places, roads, census: census.sections, parking: { facilities: parking.facilities },
    "source-coverage": { overture: receipt.tables, census: census.summary, parking: parking.facilities.length,
      references: [CAMERA_MASTER, CENSUS_MASTER, PARKING_MASTER].map((path) => ({ file: basename(path), sha256: sha256(path) })) },
  })) writeJson(join(output, `${name}.json`), content);
  return manifest;
}
