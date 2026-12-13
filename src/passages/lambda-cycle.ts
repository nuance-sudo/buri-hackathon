// app.py owns the per-invocation temporary directory and the S3 conditional write.
import { dailyTick } from "./daily.js";
import { cameras, predict } from "./runtime.js";
import { isIsoDate } from "../contracts/dates.js";

const [root, through, mode] = process.argv.slice(2);
if (!root || !isIsoDate(through) || !["scheduled", "offline", "smoke"].includes(mode)) {
  throw new Error("Expected temporary directory, last target date and run mode");
}
const result = await dailyTick({
  root, cameras, predict, through, offline: mode !== "scheduled", issueNow: mode === "smoke",
});
console.log(JSON.stringify(result));
