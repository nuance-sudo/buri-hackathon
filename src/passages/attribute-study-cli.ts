import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readJson } from "../adapters/files.js";
import { report } from "./attribute-report.js";
import { study } from "./attribute-study.js";
import { ATTRIBUTION, SOURCE_PAGE, timestampJst } from "./receipts.js";
import type { Camera } from "./receipts.js";

const { values } = parseArgs({ options: {
  root: { type: "string" }, from: { type: "string" }, to: { type: "string" },
  "as-of": { type: "string" }, "archive-version": { type: "string" }, out: { type: "string" },
} });
const { root, from, to, out, "archive-version": archiveVersion } = values;
if (!root || !from || !to || !out || !values["as-of"] || archiveVersion === "") {
  throw new Error("Expected --root PATH --from DATE --to DATE --as-of TIMESTAMP --out NEW_DIR [--archive-version VERSION]");
}
const catalog = fileURLToPath(new URL("../../data/reference/toyama_ai_camera_locations.json", import.meta.url));
const cameras = readJson<{ cameras: Camera[] }>(catalog).cameras;
const asOf = timestampJst(values["as-of"]);
const start = performance.now();
const summary = report();
const results: string[] = [];
const metadata = study({ root, from, to, asOf, cameras, archiveVersion }, row => {
  summary.record(row);
  results.push(JSON.stringify(row));
});
const output = {
  source: { label: ATTRIBUTION, url: SOURCE_PAGE }, from, to, asOf, archiveVersion,
  mode: archiveVersion ? "archive-backtest" : "as-of-backtest", ...metadata,
  ...summary.result(), seconds: (performance.now() - start) / 1000,
};
mkdirSync(out);
writeFileSync(join(out, "slots.ndjson"), results.join("\n") + "\n", { flag: "wx" });
writeFileSync(join(out, "summary.json"), JSON.stringify(output, null, 2) + "\n", { flag: "wx" });
console.log(out, output.mode, output.seconds, "seconds", output.scores["all/total"]);
