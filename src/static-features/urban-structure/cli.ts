import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { connect, readJson, select, sqlString, writeJson } from "../../adapters/storage.js";
import type { Row } from "../../adapters/storage.js";
import { RADII_M, STATIC_FEATURE_TABLES, URBAN_TABLE } from "../../contracts/static-features.js";
import { exportFeatureContracts, writeFeatureParquet } from "../storage.js";
import { compareFeatureRows, primaryKey } from "../verification.js";
import { readUrbanStructureParquet } from "./adapter.js";
import { buildUrbanStructure, loadUrbanInputs } from "./features.js";
import type { UrbanRow } from "./features.js";
import { ARTIFACTS, fetchSources, prepareRealInputs, REAL_INPUTS } from "./real-inputs.js";

const table = STATIC_FEATURE_TABLES[URBAN_TABLE];
const jsonFile = `${URBAN_TABLE}.json`;
const parquetFile = `${URBAN_TABLE}.parquet`;

async function immutableSnapshot(output: string, files: string[], produce: (temp: string) => Promise<void>) {
  const target = resolve(output);
  mkdirSync(dirname(target), { recursive: true });
  const temp = mkdtempSync(join(dirname(target), ".urban-structure-"));
  try {
    await produce(temp);
    try {
      renameSync(temp, target);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      for (const name of files) {
        const previous = join(target, name);
        if (!existsSync(previous) || !readFileSync(join(temp, name)).equals(readFileSync(previous))) {
          throw new Error(`Snapshot already exists with different content: ${previous}`);
        }
      }
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function coverage(rows: UrbanRow[]) {
  return Object.fromEntries(RADII_M.map((radius) => {
    const group = rows.filter((row) => row.radius_m === radius);
    return [radius, {
      locations: group.length,
      places: group.filter((row) => row.poi_total_count > 0).length,
      roads: group.filter((row) => row.road_total_length_m > 0).length,
      census_matched: group.filter((row) => row.census_matched_section_count > 0).length,
      census_locally_observed: group.filter((row) => row.census_observed_section_count > 0).length,
      parking: group.filter((row) => row.municipal_parking_count > 0).length,
    }];
  }));
}

async function build(input: string, output: string, fixture: boolean) {
  const sources = loadUrbanInputs(input);
  if (sources.manifest.data_classification !== (fixture ? "synthetic_fixture" : "estimated")) {
    throw new Error("Snapshot classification does not match build mode");
  }
  const rows = buildUrbanStructure(sources);
  const summary = coverage(rows);
  await immutableSnapshot(output, [jsonFile, parquetFile, "coverage-summary.json"], async (temp) => {
    await writeFeatureParquet(table, rows, temp);
    writeJson(join(temp, "coverage-summary.json"), summary);
  });
  console.log(JSON.stringify({ rows: rows.length, coverage: summary }, null, 2));
}

async function verify(root: string, python: string) {
  const gold = resolve(root, "gold");
  const pythonRoot = resolve(python);
  const rows = readJson<UrbanRow[]>(join(gold, jsonFile));
  const sources = loadUrbanInputs(join(root, "input"));
  const expected = new Map<string, Row>(rows.map((row) => [primaryKey(row, table.primaryKey), row]));
  const generated = buildUrbanStructure(sources);
  if (sources.cameras.length !== 27 || rows.length !== 54 || expected.size !== rows.length) {
    throw new Error("Unexpected camera/radius primary-key coverage");
  }
  const { db, close } = await connect([pythonRoot]);
  try {
    const parquet = (path: string) => select(db, `SELECT * FROM read_parquet(${sqlString(path)})`);
    const compare = (other: Row[]) => compareFeatureRows(expected, other, table.primaryKey);
    const sparkPath = join(pythonRoot, parquetFile);
    const report = {
      rows: rows.length, duplicate_keys: 0,
      rebuild_max_abs_error: compare(generated),
      python_max_abs_error: compare(readJson<Row[]>(join(pythonRoot, jsonFile))),
      parquet_max_abs_error: compare(await readUrbanStructureParquet(join(gold, parquetFile))),
      spark_parquet_max_abs_error: existsSync(sparkPath) ? compare(await parquet(join(sparkPath, "*.parquet"))) : null,
      coverage: coverage(rows),
    };
    writeJson(join(root, "quality-report.json"), report);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    close();
  }
}

try {
  const [command, ...args] = process.argv.slice(2);
  const { values: { output, fixture, python } } = parseArgs({
    args, options: { output: { type: "string" }, fixture: { type: "string" }, python: { type: "string" } },
  });
  if (command === "fetch" && !args.length) {
    console.log(JSON.stringify(await fetchSources(), null, 2));
  } else if (command === "contracts" && !fixture && !python) {
    exportFeatureContracts(output ?? join(ARTIFACTS, "contracts"), [table]);
  } else if (command === "build" && fixture && output && !python) {
    await build(fixture, output, true);
  } else if (command === "build" && !args.length) {
    await immutableSnapshot(REAL_INPUTS, [
      "manifest.json", "locations.json", "places.json", "roads.json", "census.json", "parking.json", "source-coverage.json",
    ], async (temp) => { await prepareRealInputs(temp); });
    await build(REAL_INPUTS, join(ARTIFACTS, "gold"), false);
  } else if (command === "verify" && !fixture && !output) {
    await verify(ARTIFACTS, python ?? join(ARTIFACTS, "python"));
  } else {
    throw new Error("Usage: urban-structure:fetch | :contracts [-- --output dir] | :build [-- --fixture dir --output dir] | :verify [-- --python dir]");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
