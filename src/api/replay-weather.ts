/** Re-score the original Small predictions in an offline team preview. Never open the publication ledger for writing. */
import { execFileSync } from "node:child_process";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { unzipSync, zipSync } from "fflate";
import { annualForDay } from "../passages/annual-events.js";
import { timestampJst } from "../passages/receipts.js";
import { series } from "./preview-backtest.js";
import { digest, openToyamaArchive } from "./toyama-archive.js";

const { values: { base, output, inputs, blend, snow, annual } } = parseArgs({ options: {
  base: { type: "string" }, output: { type: "string" }, inputs: { type: "string" },
  blend: { type: "string" }, snow: { type: "string" }, annual: { type: "string" },
} });
if (!base || !inputs || !blend || !snow || !annual || !output ||
    !(await realpath(dirname(output)) + sep).startsWith(await realpath(".artifacts") + sep)) {
  throw new Error("Supply --base --inputs --blend --snow --annual and a fresh --output under .artifacts");
}
await readFile(resolve(annual, "annual-events.json"));
const bytes = await readFile(base);
const archive = await openToyamaArchive(bytes, digest(bytes));
try {
  const days = archive.forecast.days.filter(d => d.publishedAs === "backtest" && d.recalculated);
  if (!days.length || new Set(days.map(d => d.day)).size !== days.length) throw new Error("Expected unique backtests");
  const payloads = [];
  for (const { day, sites, models, primary } of days) {
    const prior = (n: number) => new Date(Date.parse(day) - n * 86400000).toISOString().slice(0, 10);
    if (primary !== "chronos_small" || models.length !== 1 || models[0].id !== "latest" ||
        sites.some(s => s.predictions.latest?.length !== 24)) throw new Error("Expected an unadjusted Small preview");
    // This comparison isolates weather on days without an eligible event. Do not silently drop an event.
    if (annualForDay(annual, day, prior(1) + "T21:10:00+09:00")) throw new Error("Annual event requires separate replay");
    const ids = sites.map(s => s.locationId);
    const { grid } = await series(archive.repository, ids, prior(29), 28);
    payloads.push({ day, contexts: Object.fromEntries(grid),
      chronos: Object.fromEntries(sites.map(s => [s.locationId, s.predictions.latest])) });
  }
  const files = [inputs, blend, snow];
  const version = digest(Buffer.from(JSON.stringify(await Promise.all(files.map(async path => digest(await readFile(path)))))));
  const results = JSON.parse(execFileSync(process.env.RAIN_PYTHON ?? "python3",
    ["-m", "tools.forecast.preview_weather", ...files], {
      encoding: "utf8", input: JSON.stringify(payloads), timeout: 180000,
      env: { ...process.env, OMP_NUM_THREADS: "1", OPENBLAS_NUM_THREADS: "1", MKL_NUM_THREADS: "1" },
    }));
  const issuedAt = timestampJst(new Date().toISOString());
  for (const day of days) {
    const result = results[day.day];
    day.rain = result.rain;
    day.models = [{ id: "latest", label: "気象補正の検証", issuedAt, version },
      { ...day.models[0], id: "unadjusted", label: "補正前" }];
    for (const site of day.sites) {
      const before = site.predictions.latest;
      const latest = result.values[site.locationId];
      if (latest.length !== 24 || before.some((v, h) => v === null || h < 5 || result.rain[h] === null
        ? v !== latest[h] : !Number.isFinite(latest[h]) || latest[h] < 0)) throw new Error("Invalid replay grid");
      site.predictions = { latest, unadjusted: before };
    }
    console.log(day.day, "snow adjustments", result.snow_adjustments);
  }
  const entries = unzipSync(bytes);
  entries["forecast.json"] = Buffer.from(JSON.stringify(archive.forecast));
  const zip = zipSync(entries, { level: 6, mtime: new Date(2000, 0, 1) });
  await writeFile(output, zip, { flag: "wx", mode: 0o600 });
  console.log(digest(zip));
} finally {
  await archive.close();
}
