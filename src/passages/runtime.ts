import { execFileSync } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readJson } from "../adapters/storage.js";
import type { Camera } from "./receipts.js";
import type { Predict } from "./update-today.js";

const catalog = fileURLToPath(new URL("../../data/reference/toyama_ai_camera_locations.json", import.meta.url));
export const { cameras } = readJson<{ cameras: Camera[] }>(catalog);
if (cameras.length !== 27) throw new Error("Expected the catalog to contain all 27 public cameras");
export const predict: Predict = input => JSON.parse(execFileSync(
  process.env.CHRONOS_PYTHON ?? "python3", ["-m", "tools.forecast.intraday"], {
    encoding: "utf8", input: JSON.stringify(input), timeout: 180_000,
    env: { ...process.env, HF_HUB_OFFLINE: "1", OMP_NUM_THREADS: "1", OPENBLAS_NUM_THREADS: "1" },
  },
));

export async function withLedgerLock<T>(root: string, run: () => Promise<T>): Promise<T> {
  mkdirSync(root, { recursive: true });
  const fd = openSync(join(root, ".intraday.flock"), "a");
  try {
    // Linux flock belongs to the open file description shared with the child.
    execFileSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "inherit", fd] });
    return await run();
  } finally {
    closeSync(fd);
  }
}
