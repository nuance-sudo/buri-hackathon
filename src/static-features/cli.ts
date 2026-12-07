import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";
import { connect, copyParquet, readJson, sha256, sqlString, writeJson } from "../adapters/storage.js";
import type { Row } from "../adapters/storage.js";
import { jsonSchema, sparkSchema, TYPE_MAPPINGS } from "../contracts/schemas.js";
import { STATIC_FEATURE_TABLES } from "../contracts/static-features.js";
import type { StaticFeatureTable } from "../contracts/static-features.js";
import { buildStaticFeatures } from "./features.js";
import { verifyReal } from "./verification.js";
import type { ReferenceLocation } from "./features.js";

const ARTIFACTS = ".artifacts/issue-32";
const BRONZE = join(ARTIFACTS, "bronze");
const REAL_MANIFEST = "src/static-features/toyama-mesh-plus.json";
const CAMERA_MASTER = "data/reference/toyama_ai_camera_locations.json";
const USER_AGENT = "TOYAMA-PULSE/issue-32 (official open-data ZIP download; github.com/nuance-sudo/buri-hackathon)";
const TABLE_NAMES = Object.keys(STATIC_FEATURE_TABLES) as StaticFeatureTable[];

interface Receipt {
  file: string;
  url: string;
  sha256: string;
  bytes: number;
  last_modified: string | null;
  fetched_at_jst: string;
}

async function fetchArchives() {
  const { archives } = readJson<{ archives: Record<string, { url: string; sha256: string }> }>(REAL_MANIFEST);
  mkdirSync(BRONZE, { recursive: true });
  const ledger = join(BRONZE, "sha256-ledger.json");
  const current = existsSync(ledger) ? readJson<Receipt[]>(ledger) : [];
  const receipts: Receipt[] = [];
  let requested = false;
  for (const [file, pin] of Object.entries(archives)) {
    const path = join(BRONZE, file);
    const old = current.find((receipt) => receipt.file === file && receipt.url === pin.url && receipt.sha256 === pin.sha256);
    if (old && existsSync(path) && sha256(path) === pin.sha256) {
      receipts.push(old);
      console.log(`Verified cached ZIP: ${file} ${pin.sha256}`);
      continue;
    }
    if (requested) await setTimeout(2000);
    requested = true;
    const response = await fetch(pin.url, {
      headers: { "User-Agent": USER_AGENT }, redirect: "error", signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${pin.url}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== pin.sha256) throw new Error(`Official archive changed, review the contents and publication evidence: ${file} (${digest})`);
    writeFileSync(path, bytes);
    receipts.push({
      file, url: pin.url, sha256: digest, bytes: bytes.length, last_modified: response.headers.get("last-modified"),
      fetched_at_jst: new Date(Date.now() + 9 * 3600_000).toISOString().replace("Z", "+09:00"),
    });
    console.log(`Downloaded ZIP: ${file} ${digest}`);
  }
  writeJson(ledger, receipts);
}

function exportContracts(output: string) {
  mkdirSync(output, { recursive: true });
  for (const table of Object.values(STATIC_FEATURE_TABLES)) {
    writeJson(join(output, `${table.name}.schema.json`), jsonSchema(table));
    writeJson(join(output, `${table.name}.spark.json`), sparkSchema(table));
  }
  writeJson(join(output, "type-mappings.json"), TYPE_MAPPINGS);
}

async function writeParquet(name: StaticFeatureTable, rows: Row[], output: string) {
  const table = STATIC_FEATURE_TABLES[name];
  const { db, close } = await connect([output]);
  try {
    const columns = table.columns.map((column) => ({
      ...column, duckdb: TYPE_MAPPINGS[column.logicalType].duckdb,
    }));
    const file = join(output, `${name}.json`);
    writeJson(file, rows);
    const ddl = columns.map(({ name, duckdb, nullable }) => `${name} ${duckdb}${nullable ? "" : " NOT NULL"}`);
    const types = columns.map(({ name, duckdb }) => `${name}: ${sqlString(duckdb)}`);
    const key = table.primaryKey.join(", ");
    await db.run(`CREATE TABLE ${name} (${ddl.join(", ")}, PRIMARY KEY (${key}))`);
    await db.run(`INSERT INTO ${name} SELECT * FROM read_json(${sqlString(file)}, format='array', columns={${types.join(", ")}})`);
    await copyParquet(db, `SELECT * FROM ${name} ORDER BY ${key}`, join(output, `${name}.parquet`));
  } finally {
    close();
  }
}

function summarize(data: ReturnType<typeof buildStaticFeatures>) {
  const groups = new Map<string, typeof data.gold_location_mesh_features>();
  for (const row of data.gold_location_mesh_features) {
    const key = `${row.stat_reference_date}:${row.radius_m}`;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return {
    mesh_profile_rows: data.gold_mesh_profile.length,
    location_feature_rows: data.gold_location_mesh_features.length,
    by_date_radius: Object.fromEntries([...groups].map(([key, rows]) => {
      const values = (name: keyof typeof rows[number]) => rows.flatMap((row) => {
        const value = row[name];
        return typeof value === "number" ? [value] : [];
      });
      const distribution = (name: keyof typeof rows[number]) => {
        const sample = values(name).sort((a, b) => a - b);
        if (!sample.length) return null;
        const mid = Math.floor(sample.length / 2);
        const median = sample.length % 2 ? sample[mid] : (sample[mid - 1] + sample[mid]) / 2;
        return { min: sample[0], median, max: sample.at(-1) };
      };
      return [key, {
        locations: rows.length, population_locations: values("population_weighted_sum").length,
        intersecting_meshes: values("intersecting_mesh_count").reduce((a, b) => a + b, 0),
        missing_population_meshes: values("missing_mesh_count").reduce((a, b) => a + b, 0),
        coverage: distribution("coverage_ratio"), population: distribution("population_weighted_sum"),
        population_delta: distribution("population_delta_r3_r7_weighted_sum"),
        social_change: distribution("social_change_net_weighted_sum"),
        social_change_coverage: distribution("social_change_coverage_ratio"),
        commercial_walk: distribution("commercial_walk_coverage_ratio"),
        commercial_market: distribution("commercial_market_coverage_ratio"),
        public_facility: distribution("public_facility_coverage_ratio"),
      }];
    })),
  };
}

async function build(output: string, manifest: string, input: string, reference: string, fixture: boolean) {
  const { crs, cameras } = readJson<{ crs: string; cameras: ReferenceLocation[] }>(reference);
  if (crs !== "EPSG:4326" || !cameras.length || (!fixture && cameras.length !== 27)) {
    throw new Error("Unexpected camera master CRS or count");
  }
  const data = buildStaticFeatures(manifest, input, cameras);
  if (data.gold_mesh_profile[0]?.data_classification !== (fixture ? "synthetic_fixture" : "estimated")) {
    throw new Error("Manifest classification does not match the CLI mode");
  }
  const target = resolve(output);
  mkdirSync(dirname(target), { recursive: true });
  const temp = mkdtempSync(join(dirname(target), ".mesh-plus-"));
  try {
    for (const name of TABLE_NAMES) await writeParquet(name, data[name], temp);
    writeJson(join(temp, "coverage-summary.json"), summarize(data));
    try {
      renameSync(temp, target);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      for (const file of TABLE_NAMES.flatMap((table) => [`${table}.json`, `${table}.parquet`]).concat("coverage-summary.json")) {
        const existing = join(target, file);
        if (!existsSync(existing) || !readFileSync(existing).equals(readFileSync(join(temp, file)))) {
          throw new Error(`Output differs from the existing snapshot: ${existing}`);
        }
      }
    }
    console.log(JSON.stringify({ output: target, ...summarize(data) }, null, 2));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

try {
  const [command, ...args] = process.argv.slice(2);
  const { values: { output, fixture } } = parseArgs({
    args, options: { output: { type: "string" }, fixture: { type: "string" } },
  });
  if (command === "fetch" && !output && !fixture) await fetchArchives();
  else if (command === "contracts" && output && !fixture) exportContracts(output);
  else if (command === "build" && fixture && output) {
    await build(output, join(fixture, "manifest.json"), fixture, join(fixture, "locations.json"), true);
  } else if (command === "build" && !fixture && !output) {
    await build(join(ARTIFACTS, "gold"), REAL_MANIFEST, BRONZE, CAMERA_MASTER, false);
  } else if (command === "verify" && !output && !fixture) {
    await verifyReal(ARTIFACTS, CAMERA_MASTER);
  } else throw new Error("Usage: mesh-plus:fetch | mesh-plus:contracts -- --output <dir> | mesh-plus:build [-- --fixture <dir> --output <dir>] | mesh-plus:verify");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
