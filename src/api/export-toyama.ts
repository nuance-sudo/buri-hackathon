import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { zipSync } from "fflate";
import { FabricLakehouseSnapshotAdapter } from "../adapters/fabric-snapshot.js";
import { FABRIC_MANIFEST } from "../adapters/storage.js";
import { LocationType } from "../contracts/enums.js";
import { previewBacktest } from "./preview-backtest.js";
import { predict } from "../passages/runtime.js";
import { readLocalForecast } from "./local-forecast.js";
import { prototypeEvents } from "./preview-toyama.js";
import { digest, openToyamaArchive, parquetFiles } from "./toyama-archive.js";

const { values } = parseArgs({ options: {
  fabric: { type: "string" }, "backtest-from": { type: "string" }, "backtest-to": { type: "string" },
  output: { type: "string" }, "forecast-root": { type: "string" },
} });
if (!values.output || !(await realpath(dirname(values.output)) + sep).startsWith(resolve(".artifacts") + sep)) {
  throw new Error("Specify --output in an existing directory inside .artifacts");
}
const root = values.fabric ?? ".artifacts/real-2026-full/fabric-v2";
const manifest = await readFile(join(root, FABRIC_MANIFEST));
const files: Record<string, Uint8Array> = { [FABRIC_MANIFEST]: manifest };
for (const [path, sha] of parquetFiles(JSON.parse(manifest.toString()))) {
  const data = await readFile(join(root, path));
  if (digest(data) !== sha) throw new Error("Parquet digest mismatch");
  files[path] = data;
}
for (const name of ["gold_location_mesh_features", "gold_mesh_profile", "gold_location_urban_structure"]) {
  const issue = name === "gold_location_urban_structure" ? 33 : 32;
  files[name + ".json"] = await readFile(`.artifacts/issue-${issue}/gold/${name}.json`);
}
files["parking-reference.json"] = await readFile("data/reference/toyama_municipal_parking_r6.json");
files["tram-network.json"] = await readFile("data/reference/toyama_tram_network.json");
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
files["events.json"] = json(prototypeEvents(await readFile("docs/map-prototype.html", "utf8")));
const forecast = await readLocalForecast(values["forecast-root"]);
const local = new FabricLakehouseSnapshotAdapter(root);
try {
  const from = values["backtest-from"];
  const to = values["backtest-to"];
  if (from !== undefined || to !== undefined) {
    if (!from || !to || forecast.days.some(({ day }) => day >= from && day <= to)) {
      throw new Error("Supply both backtest dates outside the published period");
    }
    forecast.days.push(...await previewBacktest(local, from, to, predict));
    forecast.days.sort((a, b) => b.day.localeCompare(a.day));
  }
  files["forecast.json"] = json(forecast);
  files["dates.json"] = json(await local.listPedestrianDates());
} finally {
  await local.close();
}
const bytes = zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) });
const sha = digest(bytes);
const preview = await openToyamaArchive(bytes, sha);
try {
  const cameras = (await preview.repository.listLocations({ locationType: LocationType.CAMERA })).items;
  const reference = JSON.parse(await readFile("data/reference/toyama_ai_camera_locations.json", "utf8")).cameras;
  const stops = await preview.repository.listLocations({ locationType: LocationType.TRAM_STOP });
  const dates = await preview.repository.listPedestrianDates();
  if (dates.dataClassification !== "observed" || !dates.items.some(day => day.validLocationCount === 27) ||
      stops.items.length !== 39 || cameras.length !== 27 || cameras.some((site, i) => {
        const ref = reference[i];
        return site.locationId !== ref.location_id || site.displayName !== ref.display_name ||
          site.longitude !== ref.longitude || site.latitude !== ref.latitude || site.cameraCount !== ref.camera_count ||
          site.coordinatePrecision !== ref.coordinatePrecision;
      }) || preview.forecast.days.some(day => day.sites.some(site => !cameras.some(c => c.locationId === site.locationId)))) {
    throw new Error("Unexpected Toyama coverage or reference coordinates");
  }
  await writeFile(values.output, bytes, { flag: "wx", mode: 0o600 });
  console.log(sha);
} finally {
  await preview.close();
}
