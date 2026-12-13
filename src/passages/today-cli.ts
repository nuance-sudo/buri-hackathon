import { execFileSync } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readJson } from "../adapters/storage.js";
import type { Camera } from "./receipts.js";
import { updateToday } from "./update-today.js";
import type { Predict } from "./update-today.js";

const { values } = parseArgs({ options: {
  root: { type: "string" }, "hourly-dir": { type: "string" },
  watch: { type: "boolean" }, offline: { type: "boolean" },
} });
if (!values.root) throw new Error("Usage: npm run forecast:today -- --root PATH [--hourly-dir DIR] [--offline] [--watch]");
const root = resolve(values.root);
const catalog = fileURLToPath(new URL("../../data/reference/toyama_ai_camera_locations.json", import.meta.url));
const { cameras } = readJson<{ cameras: Camera[] }>(catalog);
if (cameras.length !== 27) throw new Error("Expected the catalog to contain all 27 public cameras");
const predict: Predict = input => JSON.parse(execFileSync(
  process.env.CHRONOS_PYTHON ?? "python3", ["-m", "tools.forecast.intraday"], {
    encoding: "utf8", input: JSON.stringify(input), timeout: 180_000,
    env: { ...process.env, HF_HUB_OFFLINE: "1", OMP_NUM_THREADS: "1", OPENBLAS_NUM_THREADS: "1" },
  },
));

mkdirSync(root, { recursive: true });
let offline = values.offline;
do {
  try {
    const fd = openSync(join(root, ".intraday.flock"), "a");
    try {
      // Linux flock is tied to the shared open file description, even if this CLI is killed.
      execFileSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "inherit", fd] });
      const result = await updateToday({
        root, cameras, predict, hourlyDir: values["hourly-dir"], offline,
        onWarning: (message, stop) => {
          console.error(new Date().toISOString(), message);
          if (stop) offline = true;
        },
      });
      console.log(JSON.stringify({ checked_at: new Date().toISOString(), offline: Boolean(offline), ...result }));
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    console.error(new Date().toISOString(), error instanceof Error ? error.message : error);
    if (!values.watch) process.exitCode = 1;
  }
  if (values.watch) await sleep(15 * 60_000);
} while (values.watch);
