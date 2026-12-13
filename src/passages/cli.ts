import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { readJson } from "../adapters/storage.js";
import { fetchPassages } from "./fetch.js";
import { importBronze, rangeTargets, timestampJst } from "./receipts.js";
import type { Camera } from "./receipts.js";
import { buildPassages } from "./snapshot.js";

const USAGE = `Usage:
  npm run passages -- fetch --root PATH [--from YYYY-MM-DD --to YYYY-MM-DD] [--refresh]
  npm run passages -- import-bronze --root PATH --bronze PATH --from YYYY-MM-DD --to YYYY-MM-DD
  npm run passages -- build --root PATH --from YYYY-MM-DD --to YYYY-MM-DD --as-of TIMESTAMP
`;

async function main(): Promise<number> {
  const { positionals: [command, ...extra], values } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: "string" }, bronze: { type: "string" }, from: { type: "string" }, to: { type: "string" },
      "as-of": { type: "string" }, refresh: { type: "boolean" }, help: { type: "boolean" },
    },
  });
  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (extra.length || !values.root || !["fetch", "import-bronze", "build"].includes(command)) {
    throw new Error(USAGE);
  }
  if ((command !== "fetch" && values.refresh) || (command !== "build" && values["as-of"]) ||
      (command !== "import-bronze" && values.bronze)) throw new Error(USAGE);
  // Subtract 25 hours, then take the JST civil date of the latest scheduled update.
  const latestDay = timestampJst(new Date(Date.now() - 25 * 3600_000).toISOString()).slice(0, 10);
  const from = values.from ?? (command === "fetch" ? latestDay : undefined);
  const to = values.to ?? (command === "fetch" ? from : undefined);
  if (!from || !to || (values.to && !values.from)) throw new Error(USAGE);
  const range = { from, to };
  const catalog = fileURLToPath(new URL("../../data/reference/toyama_ai_camera_locations.json", import.meta.url));
  const cameras = readJson<{ cameras: Camera[] }>(catalog).cameras
    .map(({ location_id, supports_attributes }) => ({ location_id, supports_attributes }));
  if (cameras.length !== 27) throw new Error("Expected the catalog to contain all 27 public cameras");
  const targets = rangeTargets(range, cameras);
  const root = resolve(values.root);
  if (command === "fetch") {
    const result = await fetchPassages(root, targets, { refresh: values.refresh });
    console.log(JSON.stringify(result, null, 2));
    return result.stopped || result.http_error || result.transport_error || result.invalid_csv ? 1 : 0;
  }
  if (command === "import-bronze" && values.bronze) {
    const result = importBronze(root, resolve(values.bronze), targets);
    console.log(JSON.stringify(result, null, 2));
    return result.invalid_csv || result.absent_from_import ? 1 : 0;
  }
  if (command === "build" && values["as-of"]) {
    console.log(await buildPassages(root, range, targets, values["as-of"]));
    return 0;
  }
  throw new Error(USAGE);
}

main().then((code) => { process.exitCode = code; }).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
