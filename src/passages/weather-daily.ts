import { execFileSync } from "node:child_process";
import { existsSync, linkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { isAnnualHour } from "./annual-events.js";
import { dayAheadInputs, readDayAhead } from "./day-ahead.js";
import type { DayAhead } from "./day-ahead.js";
import { digest, timestampJst } from "./receipts.js";
import type { Camera } from "./receipts.js";

const HOUR = 3600000;
const hours = Array.from({length: 24}, (_, i) => i);
const valid = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const source = (run: string) => "https://single-runs-api.open-meteo.com/v1/forecast?" +
  "latitude=36.7&longitude=137.21&hourly=precipitation&run=" + run + "&models=jma_msm&forecast_days=2";

interface Run {
  url: string; run_utc: string; fetched_at_jst: string; raw: string; sha256: string;
}

export function alignRun(day: string, run: Run, cutoff: string) {
  const start = Date.parse(run.run_utc + "Z");
  const target = Date.parse(day + "T00:00:00+09:00");
  const fetched = timestampJst(run.fetched_at_jst);
  if (![9, 12, 15].includes((target - start) / HOUR) || run.url !== source(run.run_utc) ||
      digest(run.raw) !== run.sha256 || Date.parse(fetched) < start || fetched > timestampJst(cutoff) ||
      Date.parse(fetched) >= target) throw new Error("Incorrect or late forecast run");
  const data = JSON.parse(run.raw);
  const values = data.hourly.precipitation;
  if (data.utc_offset_seconds !== 0 || data.hourly_units.precipitation !== "mm" ||
      !(Math.abs(data.latitude - 36.7) <= .05 && Math.abs(data.longitude - 137.21) <= .05) ||
      !Array.isArray(values) || values.length !== data.hourly.time.length ||
      values.some((v, i) => (v !== null && !valid(v)) ||
        data.hourly.time[i] !== new Date(start + HOUR * i).toISOString().slice(0,16))) {
    throw new Error("Unexpected JMA MSM response");
  }
  // Open-Meteo labels each interval at its END, including the following midnight.
  return hours.map(h => values[(target - start) / HOUR + h + 1] ?? null) as (number | null)[];
}

async function fetchRun(day: string, now: () => number, request: typeof fetch) {
  for (const offset of [9, 12, 15]) {
    const run_utc = new Date(Date.parse(day + "T00:00:00+09:00") - offset * HOUR).toISOString().slice(0,16);
    const url = source(run_utc);
    if (Date.parse(run_utc + "Z") > now()) continue;
    const response = await request(url, { signal: AbortSignal.timeout(8000), redirect: "error" });
    if (response.status === 404) continue;
    if (!response.ok) throw new Error("Open-Meteo HTTP " + response.status);
    const raw = await response.text();
    const fetched_at_jst = timestampJst(new Date(now()).toISOString());
    const run = { url, run_utc, raw, fetched_at_jst, sha256: digest(raw) };
    if (alignRun(day, run, fetched_at_jst).some(valid)) return run;
  }
}

type Series = Record<string, (number | null)[]>;
interface Payload { day: string; contexts: Series; chronos: Series; history: Series; rain: (number | null)[] }
type WeatherPredictor = (model: string, payload: Payload) => Series;
const predictJoint: WeatherPredictor = (model, payload) => JSON.parse(execFileSync(
  process.env.CHRONOS_PYTHON ?? process.env.RAIN_PYTHON ?? "python3", ["-m", "tools.forecast.chronos_weather", model], {
    input: JSON.stringify(payload), encoding: "utf8", timeout: 180_000,
    env: { ...process.env, HF_HUB_OFFLINE: "1", OPENBLAS_NUM_THREADS: "1", OMP_NUM_THREADS: "1", MKL_NUM_THREADS: "1" },
  }));

export function weatherRows(forecast: DayAhead, values: Series, rain: (number | null)[]) {
  const primary = forecast.primary_model ?? "chronos_mini";
  const baseline = forecast.rows.filter(row => row.model === primary);
  if (baseline.length !== forecast.location_ids.length * hours.length) {
    throw new Error("Primary forecast grid is incomplete");
  }
  const event = new Map(forecast.rows.filter(r => r.model === "chronos_event")
    .map(r => [r.location_id + r.target_at_jst, r.predicted_count]));
  return baseline.map(r => {
    const id = r.location_id, h = Number(r.target_at_jst.slice(11, 13));
    const count = values[id]?.[h];
    if (values[id]?.length !== 24 || (r.predicted_count === null ? count !== null : !valid(count))) {
      throw new Error("Weather model coverage differs from the primary forecast");
    }
    // Keep the validated event adjustment in its own window. Never compound two corrections.
    const useEvent = forecast.annual_event?.offsets[id]?.[h] !== undefined &&
      isAnnualHour(forecast.annual_event.series_id, h);
    const adjusted = h >= 5 && valid(rain[h]) ? count : r.predicted_count;
    const latest = useEvent ? event.get(id + r.target_at_jst) : adjusted;
    if (latest === undefined) throw new Error("Missing matching event prediction");
    return { location_id: id, target_at_jst: r.target_at_jst, chronos_weather: adjusted,
      latest, method: useEvent ? "chronos_event" : h >= 5 && valid(rain[h]) ? "chronos_weather" : primary };
  });
}

interface Publication {
  weather_version?: "toyama-chronos-weather-v2";
  day: string; issued_at_jst: string; baseline_sha256: string; model_sha256: string;
  primary_model?: NonNullable<DayAhead["primary_model"]>; gpu_sha256?: string;
  run: Run; rows: ReturnType<typeof weatherRows>; content_sha256: string;
}
export function readWeather(root: string, forecast: DayAhead): Publication | undefined {
  const file = join(root, "day-ahead", forecast.day, "gold_weather.json");
  if (!existsSync(file)) return;
  const doc: Publication = JSON.parse(readFileSync(file,"utf8"));
  const {content_sha256, ...body} = doc;
  if (digest(JSON.stringify(body)) !== content_sha256 || doc.day !== forecast.day ||
      doc.baseline_sha256 !== forecast.content_sha256 ||
      (doc.primary_model ?? "chronos_mini") !== (forecast.primary_model ?? "chronos_mini") ||
      doc.gpu_sha256 !== forecast.gpu_sha256 ||
      timestampJst(doc.issued_at_jst) < timestampJst(forecast.issued_at_jst) ||
      doc.issued_at_jst.slice(0,10) !== forecast.issued_at_jst.slice(0,10)) throw new Error("Weather supplement mismatch");
  alignRun(doc.day, doc.run, doc.issued_at_jst);
  return doc;
}

export async function issueWeather(root: string, day: string, cameras: readonly Camera[], now: () => number,
    offline: boolean, request = fetch, predict = predictJoint) {
  const model = join(root, "day-ahead", "weather-model.json");
  if (!existsSync(model)) return;
  const forecast = readDayAhead(root, day);
  const directory = join(root, "day-ahead", day);
  const previous = readWeather(root, forecast);
  if (previous) return {status: "unchanged", day, issued_at_jst: previous.issued_at_jst};
  const saved = join(directory, "weather-run.json");
  const run: Run | undefined = existsSync(saved) ? JSON.parse(readFileSync(saved,"utf8")) :
    offline ? undefined : await fetchRun(day, now, request);
  if (!run) return {status: "no_forecast", day};
  const rain = alignRun(day, run, new Date(now()).toISOString());
  if (!rain.some(valid)) return {status: "no_forecast", day};
  if (!existsSync(saved)) writeFileSync(saved, JSON.stringify(run), {flag:"wx"});
  const {contexts, inputs} = dayAheadInputs(root, cameras, forecast.cutoff_jst.slice(0,10), forecast.cutoff_jst);
  if (JSON.stringify(inputs) !== JSON.stringify(forecast.inputs)) throw new Error("Baseline inputs changed");
  const chronos: Series = Object.fromEntries(forecast.location_ids.map(id => [id, Array(24).fill(null)]));
  const primary_model = forecast.primary_model ?? "chronos_mini";
  for (const r of forecast.rows) if (r.model === primary_model) {
    chronos[r.location_id][Number(r.target_at_jst.slice(11,13))] = r.predicted_count;
  }
  const model_sha256 = digest(readFileSync(model));
  // D-29..D-2 align with the 28 days of counts. D-1 only supplies a forecast for the bridge day.
  const history: Series = {};
  for (let lag = 1; lag <= 29; lag++) {
    const prior = new Date(Date.parse(day) - lag * 24 * HOUR).toISOString().slice(0, 10);
    const file = join(root, "day-ahead", prior, "weather-run.json");
    if (existsSync(file)) history[prior] = alignRun(prior, JSON.parse(readFileSync(file, "utf8")), forecast.cutoff_jst);
  }
  const rows = weatherRows(forecast, predict(model, { day, contexts, chronos, rain, history }), rain);
  const issued_at_jst = timestampJst(new Date(now()).toISOString());
  if (issued_at_jst.slice(0,10) !== forecast.issued_at_jst.slice(0,10) ||
      issued_at_jst < timestampJst(run.fetched_at_jst) || issued_at_jst < timestampJst(forecast.issued_at_jst) ||
      model_sha256 !== digest(readFileSync(model))) throw new Error("Weather issuance changed during prediction");
  const weather_version = "toyama-chronos-weather-v2" as const;
  const body = {
    weather_version, day, issued_at_jst, baseline_sha256: forecast.content_sha256, model_sha256, primary_model,
    ...(primary_model === "chronos_base" && { gpu_sha256: forecast.gpu_sha256 }),
    attribution: "Open-Meteo / JMA MSM, CC BY 4.0", run, rain,
    ...(Object.keys(history).length && { history_sha256: digest(JSON.stringify(history)) }), rows };
  const temp = join(directory, "." + randomUUID() + ".part");
  writeFileSync(temp, JSON.stringify({...body, content_sha256: digest(JSON.stringify(body))}) + "\n", {flag:"wx"});
  try { linkSync(temp, join(directory, "gold_weather.json")); }
  finally { rmSync(temp, {force:true}); }
  return { status:"published", day, issued_at_jst, available: rows.filter(r => r.latest !== null).length,
    run_utc: run.run_utc, model_sha256, primary_model, weather_version };
}
