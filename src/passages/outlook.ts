import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { hourStart } from "../contracts/constants.js";
import { readDayAhead, readPublicationGpu } from "./day-ahead.js";
import type { DayAhead } from "./day-ahead.js";
import { digest, timestampJst } from "./receipts.js";
import type { Camera } from "./receipts.js";
import { alignRun, readWeather } from "./weather-daily.js";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
export const AFTERNOON_HOURS = HOURS.slice(13);
type Count = number | null;
type Series = Record<string, Count[]>;
const isCount = (value: unknown): value is Count =>
  value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0);
const clock = (now: () => number) => timestampJst(new Date(now()).toISOString());
const previousDay = (day: string) => new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
const get = (file: string) => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
const key = (location: string, hour: number) => location + ":" + hour;
const targetHour = (target: string) => Number(target.slice(11, 13));
const weatherFile = (root: string, day: string) => join(root, "day-ahead", day, "gold_outlook.json");
const afternoonFile = (root: string, day: string) => join(root, "intraday", day, "gold_afternoon.json");

type Supplement = NonNullable<ReturnType<typeof readWeather>>;
type Payload = { day: string; offline: boolean; weather_inputs?: unknown };
type SnowRow = { location_id: string; hour: number; base: Count; latest: Count; group: string; factor: number };
type AfternoonRow = {
  location_id: string; hour: number; chronos: Count; weather: Count; roof: Count; latest: Count;
  method: string; setting: string | null; weather_method: string | null; route_share: number | null;
};
type RunResult<Row> = {
  status: "published" | "no_weather"; rows: Row[]; weather_inputs: unknown;
} & Record<string, unknown>;
type Run<Input extends Payload, Row> = (model: string, payload: Input) => RunResult<Row>;

function runWeather(moduleName: "snow_live" | "pm_live", model: string, payload: Payload) {
  const executable = process.env.RAIN_PYTHON ?? process.env.CHRONOS_PYTHON ?? "python3";
  return JSON.parse(execFileSync(executable, ["-m", "tools.forecast." + moduleName, model], {
    input: JSON.stringify(payload), encoding: "utf8", timeout: 60_000,
    env: { ...process.env, OMP_NUM_THREADS: "1", OPENBLAS_NUM_THREADS: "1", MKL_NUM_THREADS: "1" },
  }));
}

function readArtifact<Body extends { day: string; issued_at_jst: string }>(file: string, day: string) {
  const value: (Body & { content_sha256: string }) | undefined = get(file);
  if (!value) return;
  const { content_sha256, ...body } = value;
  if (value.day !== day || timestampJst(value.issued_at_jst) !== value.issued_at_jst ||
      content_sha256 !== digest(JSON.stringify(body))) {
    throw new Error("Forecast publication hash or date mismatch");
  }
  return value;
}

function publish(file: string, body: Record<string, unknown>) {
  const content_sha256 = digest(JSON.stringify(body));
  const temporary = join(dirname(file), "." + randomUUID() + ".part");
  try {
    writeFileSync(temporary, JSON.stringify({ ...body, content_sha256 }) + "\n", { flag: "wx" });
    linkSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
  return content_sha256;
}

function series<Row extends { location_id: string; target_at_jst: string }>(
    rows: readonly Row[], day: string, sites: readonly string[], hours: readonly number[],
    value: (row: Row) => Count): Series {
  const values: Series = Object.fromEntries(sites.map(site => [site, Array(24).fill(null)]));
  const seen = new Set<string>();
  for (const row of rows) {
    const hour = targetHour(row.target_at_jst);
    const count = value(row);
    if (!Object.hasOwn(values, row.location_id) || !hours.includes(hour) ||
        row.target_at_jst !== hourStart(day, hour) || !isCount(count) || seen.has(key(row.location_id, hour))) {
      throw new Error("Invalid forecast row, location or time");
    }
    seen.add(key(row.location_id, hour));
    values[row.location_id][hour] = count;
  }
  if (seen.size !== sites.length * hours.length) throw new Error("Forecast grid is incomplete");
  return values;
}

type Period = "previous" | "current";
export type EventClassification = {
  model: "gpt-6-luna";
  labels: Record<Period, { setting: string; format: string }>;
  sources: Record<Period, { source: string; fetched: string; sha256: string }>;
};

function eventDecision(forecast: DayAhead, classification?: EventClassification) {
  const annual = forecast.annual_event;
  if (!annual) return { decision: "no_event", differences: [] };
  const burikaigi = annual.series_id === "burikaigi";
  // The Python parent validates the classification and passes it for this call only.
  const used = burikaigi && forecast.primary_model === "chronos_small" ? classification : undefined;
  const decisions = used?.labels;
  const labels = {
    setting: new Set(["indoor", "outdoor", "covered"]),
    format: new Set(["walk_in", "seated"]),
  };
  const differences = (["setting", "format"] as const).flatMap(field => {
    const previous = decisions?.previous?.[field];
    const current = decisions?.current?.[field];
    return previous && current && labels[field].has(previous) && labels[field].has(current) && current !== previous
      ? [{ field, previous, current }] : [];
  });
  return {
    decision: differences.length ? "skip_annual" : "keep_annual",
    series_id: annual.series_id,
    profile_sha256: annual.profile_sha256,
    ...(decisions && { labels: decisions }),
    ...(used && { model: used.model, sources: used.sources }),
    differences,
  };
}

interface Outlook {
  day: string; issued_at_jst: string; baseline_sha256: string; weather_sha256: string;
  snow_model_sha256: string; gpu_sha256: string | null;
  primary_model?: NonNullable<DayAhead["primary_model"]>;
  event_decision: ReturnType<typeof eventDecision>;
  rows: {
    location_id: string; target_at_jst: string; chronos_weather: Count; chronos_snow: Count;
    latest: Count; method: string; group: string; factor: number;
  }[];
}

export function readOutlook(root: string, forecast: DayAhead, weather: Supplement | undefined) {
  const result = readArtifact<Outlook>(weatherFile(root, forecast.day), forecast.day);
  if (result && (!weather || result.baseline_sha256 !== forecast.content_sha256 ||
      result.weather_sha256 !== weather.content_sha256 || result.issued_at_jst < weather.issued_at_jst ||
      (result.primary_model ?? "chronos_mini") !== (forecast.primary_model ?? "chronos_mini") ||
      (forecast.primary_model === "chronos_base" && result.gpu_sha256 !== forecast.gpu_sha256) ||
      result.issued_at_jst.slice(0, 10) !== previousDay(forecast.day))) {
    throw new Error("Outlook has a different initial forecast or time");
  }
  return result;
}

export function issueOutlook(root: string, day: string, now: () => number, offline: boolean,
    run: Run<Payload & { base: Series }, SnowRow> = (model, data) => runWeather("snow_live", model, data),
    classification?: EventClassification) {
  const model = join(root, "day-ahead", "snow-model.json");
  if (!existsSync(model)) return;
  const forecast = readDayAhead(root, day);
  const weather = readWeather(root, forecast);
  if (!weather) return { status: "no_rain_forecast", day };
  const prior = readOutlook(root, forecast, weather);
  const start = clock(now);
  if (start.slice(0, 10) !== previousDay(day) || start < weather.issued_at_jst) {
    throw new Error("Expected the previous JST day after rain forecast issuance");
  }
  if (prior) {
    if (start < prior.issued_at_jst) throw new Error("Clock precedes the outlook");
    return { status: "unchanged", day, issued_at_jst: prior.issued_at_jst };
  }

  const primary_model = forecast.primary_model ?? "chronos_mini";
  const gpu = primary_model === "chronos_base" ? readPublicationGpu(root, forecast) : undefined;
  if (gpu && timestampJst(gpu.issued_at_jst) > start) throw new Error("GPU forecast follows the outlook");
  if (primary_model === "chronos_base" && (!gpu || gpu.content_sha256 !== forecast.gpu_sha256)) {
    throw new Error("Selected GPU forecast differs from the outlook input");
  }
  const event_decision = eventDecision(forecast, offline ? undefined : classification);
  const rain = alignRun(day, weather.run, weather.issued_at_jst);
  const base = series(weather.rows, day, forecast.location_ids, HOURS, row => row.chronos_weather);
  const weather_inputs = get(join(root, "day-ahead", day, "snow-inputs.json"));
  const snow_model_sha256 = digest(readFileSync(model));
  const { rows: computed, ...snow } = run(model, { day, offline, base, ...(weather_inputs && { weather_inputs }) });
  if (!["published", "no_weather"].includes(snow.status) || computed.length !== weather.rows.length) {
    throw new Error("Unexpected snow forecast status or grid");
  }
  const grid = new Map(computed.map(row => [key(row.location_id, row.hour), row]));
  if (grid.size !== computed.length) throw new Error("Duplicate snow forecast row");
  const rows = weather.rows.map(row => {
    const hour = targetHour(row.target_at_jst);
    const candidate = grid.get(key(row.location_id, hour));
    if (!candidate || !isCount(candidate.latest) || candidate.base !== row.chronos_weather ||
        (candidate.latest === null) !== (candidate.base === null) ||
        !Number.isFinite(candidate.factor) || candidate.factor <= 0 ||
        typeof candidate.group !== "string" ||
        (snow.status === "no_weather" && candidate.latest !== candidate.base)) {
      throw new Error("Invalid snow forecast");
    }
    const useEvent = row.method === "chronos_event" && event_decision.decision === "keep_annual";
    const rainModelUsed = hour >= 5 && rain[hour] !== null;
    const chronos_snow = rainModelUsed ? candidate.latest : row.chronos_weather;
    const latest = useEvent ? row.latest : chronos_snow;
    const method = useEvent ? "chronos_event" : chronos_snow !== candidate.base ? "chronos_snow" :
      rainModelUsed ? "chronos_weather" : primary_model;
    return {
      location_id: row.location_id, target_at_jst: row.target_at_jst, chronos_weather: row.chronos_weather,
      chronos_snow, latest, method, group: candidate.group, factor: rainModelUsed ? candidate.factor : 1,
    };
  });
  const issued_at_jst = clock(now);
  if (issued_at_jst.slice(0, 10) !== previousDay(day) || issued_at_jst < start ||
      snow_model_sha256 !== digest(readFileSync(model))) throw new Error("Issue window or model changed");

  const content_sha256 = publish(weatherFile(root, day), {
    day, issued_at_jst, baseline_sha256: forecast.content_sha256, weather_sha256: weather.content_sha256,
    primary_model, snow_model_sha256, gpu_sha256: gpu?.content_sha256 ?? null, event_decision, snow, rows,
  });
  return {
    status: "published", day, issued_at_jst, available: rows.filter(row => row.latest !== null).length,
    snow_slots: rows.filter(r => r.chronos_snow !== r.chronos_weather).length,
    event_decision: event_decision.decision, primary_model, content_sha256,
  };
}

interface Intraday {
  metadata?: { model?: string };
  kind: string; target_day_jst: string; issued_at_jst: string; cutoff_jst: string;
  rows: { location_id: string; target_at_jst: string; predicted_count: Count }[];
}

function readIntraday(root: string, day: string, id?: string) {
  if (id !== undefined && !/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid intraday forecast hash");
  const dir = join(root, "intraday", day);
  const data: Intraday | undefined = get(join(dir, (id ?? "latest") + ".json"));
  if (!data) return;
  const sha256 = digest(JSON.stringify(data));
  if (data.kind !== "intraday" || data.target_day_jst !== day ||
      timestampJst(data.issued_at_jst).slice(0, 10) !== day ||
      timestampJst(data.cutoff_jst) > timestampJst(data.issued_at_jst) ||
      (id && id !== sha256) ||
      (!id && JSON.stringify(get(join(dir, sha256 + ".json"))) !== JSON.stringify(data))) {
    throw new Error("Invalid or unversioned intraday forecast");
  }
  return { data, sha256 };
}

interface Afternoon {
  adjustment?: { model_version?: string };
  day: string; issued_at_jst: string; intraday_sha256: string; model_sha256: string;
  rows: (AfternoonRow & { target_at_jst: string })[];
}

export function readAfternoon(root: string, day: string) {
  const output = readArtifact<Afternoon>(afternoonFile(root, day), day);
  if (output) {
    const source = readIntraday(root, day, output.intraday_sha256);
    if (!source || !output.issued_at_jst.startsWith(day + "T12:") ||
        output.issued_at_jst < timestampJst(source.data.issued_at_jst)) {
      throw new Error("Afternoon forecast has a different baseline or time");
    }
  }
  return output;
}

export function issueAfternoon(root: string, day: string, cameras: readonly Camera[], now: () => number,
    offline: boolean, run: Run<Payload & { chronos: Series }, AfternoonRow> = (model, data) => runWeather("pm_live", model, data)) {
  const model = join(root, "day-ahead", "pm-model.json");
  const start = clock(now);
  if (!existsSync(model) || !start.startsWith(day + "T12:")) return;
  const previous = readAfternoon(root, day);
  if (previous) {
    if (start < previous.issued_at_jst) throw new Error("Clock precedes afternoon forecast");
    return { status: "unchanged", day, issued_at_jst: previous.issued_at_jst };
  }
  const source = readIntraday(root, day);
  if (!source || source.data.metadata?.model !== "amazon/chronos-3-small") {
    return { status: "no_intraday_forecast", day };
  }
  if (timestampJst(source.data.issued_at_jst) > start) throw new Error("Intraday forecast follows the cut-off");
  const rows = source.data.rows.filter(row => AFTERNOON_HOURS.includes(targetHour(row.target_at_jst)));
  const sites = cameras.map(camera => camera.location_id);
  const chronos = series(rows, day, sites, AFTERNOON_HOURS, row => row.predicted_count);
  const model_sha256 = digest(readFileSync(model));
  const weather_inputs = get(join(root, "intraday", day, "pm-inputs.json"));
  const { rows: computed, ...adjustment } = run(model, { day, offline, chronos, ...(weather_inputs && { weather_inputs }) });
  if (adjustment.status === "no_weather") return { status: "no_weather", day, errors: adjustment.errors };
  if (adjustment.status !== "published") throw new Error("Unexpected afternoon forecast status");
  const seen = new Set<string>();
  const forecast = computed.map(row => {
    const id = key(row.location_id, row.hour);
    const count = chronos[row.location_id]?.[row.hour];
    if (seen.has(id) || !AFTERNOON_HOURS.includes(row.hour) || count === undefined || row.chronos !== count ||
        [row.weather, row.roof, row.latest].some(value => !isCount(value) || (value === null) !== (count === null))) {
      throw new Error("Invalid afternoon forecast grid or count");
    }
    seen.add(id);
    return { ...row, target_at_jst: hourStart(day, row.hour) };
  });
  if (seen.size !== sites.length * AFTERNOON_HOURS.length) throw new Error("Afternoon forecast grid is incomplete");
  const issued_at_jst = clock(now);
  if (!issued_at_jst.startsWith(day + "T12:") || issued_at_jst < start ||
      model_sha256 !== digest(readFileSync(model))) throw new Error("Noon issue window or model changed");
  const content_sha256 = publish(afternoonFile(root, day), {
    day, issued_at_jst, intraday_sha256: source.sha256, model_sha256, adjustment, rows: forecast,
  });
  return {
    status: "published", day, issued_at_jst, available: forecast.filter(row => row.latest !== null).length,
    route_slots: adjustment.route_slots, errors: adjustment.errors, content_sha256,
  };
}
