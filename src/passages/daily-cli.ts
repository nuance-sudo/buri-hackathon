import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { isIsoDate } from "../contracts/dates.js";
import { dailyTick } from "./daily.js";
import { cameras, predict, withLedgerLock } from "./runtime.js";

const { values } = parseArgs({ options: {
  "annual-root": { type: "string" }, root: { type: "string" }, "hourly-dir": { type: "string" }, through: { type: "string" },
  watch: { type: "boolean" }, offline: { type: "boolean" }, "issue-now": { type: "boolean" },
} });
if (!values.root || (values.through !== undefined && !isIsoDate(values.through)) ||
    (values.watch && (!values.through || values["issue-now"]))) {
  throw new Error("Usage: forecast:daily --root PATH [--annual-root DIR] [--offline] [--hourly-dir DIR] [--issue-now | --watch --through YYYY-MM-DD]");
}
const root = resolve(values.root);
do {
  try {
    const result = await withLedgerLock(root, () => dailyTick({
      root, cameras, predict, through: values.through, offline: values.offline,
      annualRoot: values["annual-root"],
      hourlyDir: values["hourly-dir"], issueNow: values["issue-now"],
    }));
    console.log(JSON.stringify({ checked_at: new Date().toISOString(), ...result }));
    if (result.errors.length && !values.watch) process.exitCode = 1;
    if (result.finished) break;
  } catch (error) {
    console.error(new Date().toISOString(), error instanceof Error ? error.message : error);
    if (!values.watch) process.exitCode = 1;
  }
  if (values.watch) await sleep(15 * 60_000);
} while (values.watch);
