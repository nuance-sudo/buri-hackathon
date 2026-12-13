import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { updateToday } from "./update-today.js";
import { cameras, predict, withLedgerLock } from "./runtime.js";

const { values } = parseArgs({ options: {
  root: { type: "string" }, "hourly-dir": { type: "string" },
  watch: { type: "boolean" }, offline: { type: "boolean" },
} });
if (!values.root) throw new Error("Usage: npm run forecast:today -- --root PATH [--hourly-dir DIR] [--offline] [--watch]");
const root = resolve(values.root);
let offline = values.offline;
do {
  try {
    await withLedgerLock(root, async () => {
      const result = await updateToday({
        root, cameras, predict, hourlyDir: values["hourly-dir"], offline,
        onWarning: (message, stop) => {
          console.error(new Date().toISOString(), message);
          if (stop) offline = true;
        },
      });
      console.log(JSON.stringify({ checked_at: new Date().toISOString(), offline: Boolean(offline), ...result }));
    });
  } catch (error) {
    console.error(new Date().toISOString(), error instanceof Error ? error.message : error);
    if (!values.watch) process.exitCode = 1;
  }
  if (values.watch) await sleep(15 * 60_000);
} while (values.watch);
