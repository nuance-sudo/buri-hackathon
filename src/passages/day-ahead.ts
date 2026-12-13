import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hourStart } from "../contracts/constants.js";
import { isIsoDate, isJstTimestamp } from "../contracts/dates.js";
import { PedestrianQualityFlag } from "../contracts/enums.js";
import { adjustedCount, annualForDay } from "./annual-events.js";
import type { AnnualEvent } from "./annual-events.js";
import { readGpu } from "./gpu.js";
import type { Gpu } from "./gpu.js";
import { ATTRIBUTION, SOURCE_PAGE, digest, history, normalize, rangeTargets, selectVersion, sourceIdentity, timestampJst } from "./receipts.js";
import type { Camera } from "./receipts.js";
import type { Predict } from "./update-today.js";

const HOURS = 24;
const CONTEXT_DAYS = 28;
const HORIZON = 2 * HOURS;
const WEEKLY_OFFSETS = [7, 14, 21, 28];
const DAY_MS = 86_400_000;
const shift = (day: string, n: number) => new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);
const count = (value: unknown): value is number | null =>
  value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0);

const BASELINE_VERSIONS = { prior_week: "prior-week-v1", same_weekday_mean: "same-weekday-four-weeks-v1" };
export const DAY_AHEAD_MODELS = ["prior_week", "same_weekday_mean", "chronos_mini"] as const;
type BaseModel = typeof DAY_AHEAD_MODELS[number];
type Model = BaseModel | "chronos_base" | "chronos_event";
type PrimaryModel = "chronos_base" | "chronos_mini";

interface Input {
  location_id: string;
  date: string;
  fetched_at_jst: string;
  sha256: string;
  dataset_version: string;
}

interface ForecastRow {
  location_id: string;
  target_at_jst: string;
  model: Model;
  model_version: string;
  predicted_count: number | null;
}

export interface DayAhead {
  schema_version: 1;
  day: string;
  issued_at_jst: string;
  cutoff_jst: string;
  input_id: string;
  location_ids: string[];
  models: typeof BASELINE_VERSIONS & { chronos_mini?: string; chronos_base?: string; chronos_event?: string };
  primary_model?: PrimaryModel;
  gpu_sha256?: string;
  annual_event?: AnnualEvent;
  chronos_metadata: Record<string, unknown>;
  inputs: Input[];
  source: { label: string; url: string };
  rows: ForecastRow[];
  content_sha256: string;
}

interface Options {
  root: string;
  cameras: readonly Camera[];
  predict: Predict;
  annualRoot?: string;
  onAnnualError?: (error: unknown) => void;
  onMiniError?: (error: unknown) => void;
  onGpuError?: (error: unknown) => void;
  now?: () => number;
}

function forecastPath(root: string, day: string) {
  if (!isIsoDate(day)) throw new Error("Invalid forecast target day");
  return join(root, "day-ahead", day, "gold_forecast.json");
}

export function readDayAhead(root: string, day: string): DayAhead {
  const path = forecastPath(root, day);
  const forecast = JSON.parse(readFileSync(path, "utf8")) as DayAhead;
  const { content_sha256, ...body } = forecast;
  if (digest(JSON.stringify(body)) !== content_sha256) {
    throw new Error(`Forecast content hash mismatch: ${path}`);
  }
  if (body.schema_version !== 1 || body.day !== day || !isJstTimestamp(body.issued_at_jst) ||
      !isJstTimestamp(body.cutoff_jst) || body.issued_at_jst.slice(0, 10) !== shift(day, -1) ||
      body.cutoff_jst.slice(0, 10) !== body.issued_at_jst.slice(0, 10) ||
      timestampJst(body.cutoff_jst) > timestampJst(body.issued_at_jst)) {
    throw new Error(`Invalid forecast dates or schema: ${path}`);
  }
  if (body.primary_model !== undefined && body.primary_model !== "chronos_mini" &&
      body.primary_model !== "chronos_base" ||
      (body.primary_model === "chronos_base"
        ? !(typeof body.gpu_sha256 === "string" && /^[a-f0-9]{64}$/.test(body.gpu_sha256) &&
            typeof body.models?.chronos_base === "string" && body.models.chronos_base.length > 0)
        : body.gpu_sha256 !== undefined || body.models?.chronos_base !== undefined)) {
    throw new Error(`Invalid primary forecast model: ${path}`);
  }
  return forecast;
}

function loadForecast(root: string, day: string) {
  try {
    return readDayAhead(root, day);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

function result(status: "published" | "unchanged", path: string, forecast: DayAhead) {
  return { status, day: forecast.day, issued_at_jst: forecast.issued_at_jst, path,
    primary_model: forecast.primary_model ?? "chronos_mini",
    slots: forecast.rows.length, available: forecast.rows.filter(row => row.predicted_count !== null).length };
}

export function dayAheadInputs(root: string, cameras: readonly Camera[], today: string, cutoff: string) {
  const targets = rangeTargets({ from: shift(today, -CONTEXT_DAYS), to: shift(today, -1) }, cameras);
  const locationIds = [...cameras].map(camera => camera.location_id).sort();
  const contexts: Record<string, (number | null)[]> = Object.fromEntries(locationIds.map(id => [id, []]));
  const inputs: Input[] = [];
  for (const target of targets) {
    const id = target.camera.location_id;
    const { selected } = selectVersion(history(root, target), cutoff);
    if (selected?.status === "available" && selected.content_sha256 !== null) {
      inputs.push({ location_id: id, date: target.date, fetched_at_jst: selected.fetched_at_jst,
        sha256: selected.content_sha256, dataset_version: sourceIdentity(selected).dataset_version });
      for (const row of normalize(root, target, selected)) {
        const value = row.passing_count;
        contexts[id].push(row.quality_flag === PedestrianQualityFlag.OK && count(value) ? value : null);
      }
    } else {
      contexts[id].push(...Array<null>(HOURS).fill(null));
    }
  }
  if (!Object.values(contexts).some(values => values.some(value => value !== null))) {
    throw new Error("No usable measurements acquired by the cutoff");
  }

  return { locationIds, contexts, inputs };
}

// An optional comparison must not prevent scoring or weather updates for Mini.
// A Base publication always needs the exact GPU artifact it was built from.
export function readPublicationGpu(root: string, forecast: DayAhead, onError?: (error: unknown) => void) {
  try {
    return readGpu(root, forecast.day);
  } catch (error) {
    if (!onError || forecast.primary_model !== "chronos_mini") throw error;
    onError(error);
    return undefined;
  }
}

function matchingGpu(
  root: string, day: string, cutoff: string,
  { locationIds, contexts, inputs }: ReturnType<typeof dayAheadInputs>,
) {
  const gpu = readGpu(root, day);
  if (!gpu || timestampJst(gpu.issued_at_jst) > cutoff || gpu.input_sha256 !== digest(JSON.stringify(inputs)) ||
      Object.keys(gpu.predictions).sort().join(",") !== locationIds.join(",")) return undefined;
  for (const id of locationIds) {
    const available = contexts[id].some(value => value !== null);
    if (gpu.predictions[id].some(value => available !== (value !== null))) {
      throw new Error(`GPU forecast coverage does not match history for ${id}`);
    }
  }
  return gpu;
}

function runMini(predict: Predict, { contexts, locationIds }: ReturnType<typeof dayAheadInputs>) {
  const { metadata, predictions } = predict({ contexts, horizon: HORIZON });
  if (typeof metadata?.revision !== "string" || metadata.revision.length === 0) {
    throw new Error("Missing Chronos model revision");
  }
  if (!predictions || Object.keys(predictions).length !== locationIds.length) {
    throw new Error("Unexpected forecast locations");
  }
  for (const id of locationIds) {
    const chronos = predictions[id];
    if (!Array.isArray(chronos) || chronos.length !== HORIZON || !Array.from(chronos).every(count)) {
      throw new Error(`Invalid forecast values or length for ${id}`);
    }
    const available = contexts[id].some(value => value !== null);
    if ((!available && chronos.some(value => value !== null)) ||
        (available && chronos.slice(-HOURS).every(value => value === null))) {
      throw new Error(`Forecast availability does not match history for ${id}`);
    }
  }
  return { metadata, revision: metadata.revision, predictions };
}

export function issueTomorrow({ root, cameras, predict, annualRoot, onAnnualError, onGpuError, onMiniError,
    now = Date.now }: Options) {
  const clock = () => timestampJst(new Date(now()).toISOString());
  const cutoff = clock();
  const today = cutoff.slice(0, 10);
  const day = shift(today, 1);
  const path = forecastPath(root, day);
  const existing = loadForecast(root, day);
  if (existing) {
    if (timestampJst(existing.issued_at_jst) > cutoff) throw new Error("Clock precedes forecast issue");
    return result("unchanged", path, existing);
  }

  const history = dayAheadInputs(root, cameras, today, cutoff);
  const { locationIds, contexts, inputs } = history;
  let gpu: Gpu | undefined;
  try {
    gpu = matchingGpu(root, day, cutoff, history);
  } catch (error) {
    if (!onGpuError) throw error;
    onGpuError(error);
  }

  let event: AnnualEvent | undefined;
  try {
    event = annualForDay(annualRoot ?? root, day, cutoff);
  } catch (error) {
    if (!onAnnualError) throw error;
    onAnnualError(error);
  }
  let mini: ReturnType<typeof runMini> | undefined;
  try {
    mini = runMini(predict, history);
  } catch (error) {
    if (!gpu || !onMiniError) throw error;
    onMiniError(error);
  }
  const issued = clock();
  if (issued < cutoff) throw new Error("Clock moved backwards during inference");
  if (!issued.startsWith(today + "T")) throw new Error("Inference crossed midnight before publication");

  const primary_model: PrimaryModel = gpu ? "chronos_base" : "chronos_mini";
  const revision = gpu?.revision ?? mini?.revision;
  if (!revision) throw new Error("No valid Chronos forecast");
  const eventVersion = event ? `${revision}+annual-event-v1` : undefined;
  const models = {
    ...BASELINE_VERSIONS, ...(mini && { chronos_mini: mini.revision }),
    ...(gpu ? { chronos_base: gpu.revision } : {}),
    ...(eventVersion ? { chronos_event: eventVersion } : {}),
  };
  const eventInput = event ? { annual_event: event } : {};
  const gpuInput = gpu ? { gpu_sha256: gpu.content_sha256 } : {};
  const rows: ForecastRow[] = [];
  for (const id of locationIds) {
    const chronos = mini?.predictions[id];
    const base = gpu?.predictions[id];
    for (let hour = 0; hour < HOURS; hour++) {
      // The context starts 29 days before the target day.
      const values = WEEKLY_OFFSETS.map(offset => contexts[id][(CONTEXT_DAYS + 1 - offset) * HOURS + hour]);
      const weekdays = values.filter((value): value is number => value !== null);
      const predictionsByModel = {
        prior_week: values[0],
        same_weekday_mean: weekdays.length ? weekdays.reduce((sum, value) => sum + value, 0) / weekdays.length : null,
        chronos_mini: chronos?.[HOURS + hour] ?? null,
      };
      for (const model of DAY_AHEAD_MODELS) {
        const version = models[model];
        if (!version) continue;
        rows.push({ location_id: id, target_at_jst: hourStart(day, hour), model, model_version: version,
          predicted_count: predictionsByModel[model] });
      }
      if (gpu && base) {
        rows.push({ location_id: id, target_at_jst: hourStart(day, hour), model: "chronos_base",
          model_version: gpu.revision, predicted_count: base[hour] });
      }
      if (event && eventVersion) {
        const offset = event.offsets[id]?.[hour] ?? 0;
        rows.push({ location_id: id, target_at_jst: hourStart(day, hour), model: "chronos_event",
          model_version: eventVersion, predicted_count: adjustedCount(base ? base[hour] : predictionsByModel.chronos_mini, offset) });
      }
    }
  }

  const body: Omit<DayAhead, "content_sha256"> = {
    schema_version: 1, day, issued_at_jst: issued, cutoff_jst: cutoff,
    input_id: digest(JSON.stringify({ day, cameras: locationIds, inputs, ...eventInput, ...gpuInput })),
    location_ids: locationIds, models, primary_model, chronos_metadata: mini?.metadata ?? { status: "unavailable" }, inputs, ...eventInput, ...gpuInput,
    source: { label: ATTRIBUTION, url: SOURCE_PAGE }, rows,
  };
  const forecast = { ...body, content_sha256: digest(JSON.stringify(body)) };
  const directory = join(root, "day-ahead", day);
  mkdirSync(directory, { recursive: true });
  const temp = join(directory, "." + randomUUID() + ".part");
  try {
    writeFileSync(temp, JSON.stringify(forecast, null, 2) + "\n", { flag: "wx" });
    const ready = clock();
    if (ready < issued) throw new Error("Clock moved backwards before publication");
    if (!ready.startsWith(today + "T")) throw new Error("Publication crossed midnight");
    // Publish the complete file atomically. The link fails if another process won the race.
    try {
      linkSync(temp, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      return result("unchanged", path, readDayAhead(root, day));
    }
    return result("published", path, forecast);
  } finally {
    rmSync(temp, { force: true });
  }
}
