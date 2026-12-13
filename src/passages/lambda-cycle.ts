// app.py owns the per-invocation temporary directory and the S3 conditional write.
import { join } from "node:path";
import { annualForDay } from "./annual-events.js";
import { dailyTick } from "./daily.js";
import { timestampJst } from "./receipts.js";
import { cameras, predict } from "./runtime.js";
import { isIsoDate } from "../contracts/dates.js";

const [root, through, mode] = process.argv.slice(2);
if (!root || !isIsoDate(through) || !["scheduled", "offline", "smoke"].includes(mode)) {
  throw new Error("Expected temporary directory, last target date and run mode");
}
const annualRoot = join(root, "annual");
const result = await dailyTick({
  root, cameras, predict, through, annualRoot,
  offline: mode !== "scheduled", issueNow: mode === "smoke",
});

// Verify the packaged calendar and receipts without issuing forecasts for future events.
function checkHistory() {
  const cutoff = timestampJst(new Date().toISOString());
  const start = Date.parse(cutoff.slice(0, 10));
  const profiles = [];
  for (let i = 1; i <= 366; i++) {
    const day = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    if (day > through) break;
    const profile = annualForDay(annualRoot, day, cutoff);
    if (profile) {
      profiles.push({ day, series_id: profile.series_id, locations: Object.keys(profile.offsets).sort(),
        profile_sha256: profile.profile_sha256 });
    }
  }
  return profiles;
}
console.log(JSON.stringify(mode === "smoke" ? { ...result, annual_profiles: checkHistory() } : result));
