import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CORE_HOURS, hourStart } from "../contracts/constants.js";
import { PedestrianQualityFlag } from "../contracts/enums.js";
import { AFTERNOON_HOURS, readAfternoon, readOutlook } from "./outlook.js";
import { readWeather } from "./weather-daily.js";
import { DAY_AHEAD_MODELS, readPublicationGpu } from "./day-ahead.js";
import type { DayAhead } from "./day-ahead.js";
import { ATTRIBUTION, SOURCE_PAGE, digest, expectedAt, history, normalize, rangeTargets, selectVersion, timestampJst } from "./receipts.js";
import type { Camera } from "./receipts.js";

const FORMAT = "day-ahead-evaluation-v1";
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const CORE = new Set(CORE_HOURS);
const NO_ACTUAL = PedestrianQualityFlag.MISSING_SOURCE_FILE;

interface Options {
  root: string;
  cameras: readonly Camera[];
  forecast: DayAhead;
  now?: () => number;
  onGpuError?: (error: unknown) => void;
}

interface EvaluationRow {
  location_id: string;
  target_at_jst: string;
  model: string;
  model_version: string;
  predicted_count: number | null;
  observed_count: number | null;
  quality_flag: string;
  absolute_error: number | null;
  lead_minutes: number;
  is_core_observation_hour: boolean;
  in_common_set: boolean;
}

function metrics(rows: readonly EvaluationRow[]) {
  let predicted = 0;
  let observed = 0;
  let matched = 0;
  let leadTotal = 0;
  let leadMinimum = Infinity;
  let leadMaximum = 0;
  let totalError = 0;
  let observedSum = 0;
  for (const row of rows) {
    if (row.predicted_count !== null) {
      predicted++;
      leadTotal += row.lead_minutes;
      leadMinimum = Math.min(leadMinimum, row.lead_minutes);
      leadMaximum = Math.max(leadMaximum, row.lead_minutes);
    }
    if (row.observed_count !== null) observed++;
    if (row.absolute_error === null) continue;
    matched++;
    totalError += row.absolute_error;
    observedSum += row.observed_count!;
  }
  return {
    slots: rows.length, predicted, observed, matched,
    matched_coverage: rows.length ? matched / rows.length : null,
    mae: matched ? totalError / matched : null,
    wape: observedSum > 0 ? totalError / observedSum : null,
    actual_sum: observedSum,
    absolute_error_sum: totalError,
    lead_minutes: predicted ? { min: leadMinimum, mean: leadTotal / predicted, max: leadMaximum } : null,
  };
}

function groupMetrics(rows: readonly EvaluationRow[]) {
  const core = rows.filter(row => row.is_core_observation_hour);
  return {
    all_24: metrics(rows),
    core_05_23: metrics(core),
    common_all_24: metrics(rows.filter(row => row.in_common_set)),
    common_core_05_23: metrics(core.filter(row => row.in_common_set)),
  };
}

function publishVersion(directory: string, id: string, asOf: string,
                        files: Record<string, string>): "evaluated" | "unchanged" {
  const destination = join(directory, id);
  const digests = Object.fromEntries(Object.entries(files).map(([name, content]) => [name, digest(content)]));
  const check = () => {
    const manifest = JSON.parse(readFileSync(join(destination, "manifest.json"), "utf8"));
    if (manifest.id !== id || manifest.format !== FORMAT || (timestampJst(manifest.evaluated_at_jst) !== manifest.evaluated_at_jst) ||
        JSON.stringify(manifest.sha256) !== JSON.stringify(digests) ||
        Object.entries(files).some(([name, content]) => readFileSync(join(destination, name), "utf8") !== content)) {
      throw new Error(`Stored evaluation differs from expected version: ${destination}`);
    }
  };
  if (existsSync(destination)) {
    check();
    return "unchanged";
  }

  mkdirSync(directory, { recursive: true });
  const staging = mkdtempSync(join(directory, ".staging-"));
  try {
    for (const [name, content] of Object.entries(files)) writeFileSync(join(staging, name), content);
    const manifest = { format: FORMAT, id, evaluated_at_jst: asOf, sha256: digests };
    writeFileSync(join(staging, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    try {
      renameSync(staging, destination);
      return "evaluated";
    } catch (error) {
      if (!existsSync(destination)) throw error;
      check();
      return "unchanged";
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function evaluateDay({ root, cameras, forecast, now = Date.now, onGpuError }: Options) {
  const { day, issued_at_jst, cutoff_jst, input_id } = forecast;
  const targets = rangeTargets({ from: day, to: day }, cameras);
  const midnight = Date.parse(hourStart(day, 0));
  const issuance = Date.parse(timestampJst(issued_at_jst));
  if (issuance < midnight - 86_400_000 || issuance >= midnight ||
      timestampJst(cutoff_jst) > timestampJst(issued_at_jst)) {
    throw new Error("Expected a forecast issued the previous JST day with a cutoff at or before issuance");
  }
  const asOf = timestampJst(new Date(now()).toISOString());
  const scheduled = expectedAt(day);
  if (asOf < scheduled) return { status: "awaiting_measurements" as const, day };

  const selection = targets.map(target => {
    const { selected, latest, firstAvailable, arrivalsAfter404, corrections } = selectVersion(history(root, target), asOf);
    const available = selected?.status === "available" ? selected : undefined;
    return {
      location: target.camera.location_id,
      status: available?.status ?? latest?.status ?? "awaiting_measurements",
      receipt: available ?? null,
      first_available_at_jst: firstAvailable?.fetched_at_jst ?? null,
      arrivals_after_404: arrivalsAfter404,
      corrections,
      rows: available ? normalize(root, target, available) : [],
    };
  });

  const eventVersion = forecast.models?.chronos_event;
  if (Boolean(eventVersion) !== Boolean(forecast.annual_event)) {
    throw new Error("Expected both annual event metadata and a version for chronos_event");
  }
  const omitMini = forecast.primary_model === "chronos_base" && !forecast.models.chronos_mini &&
    forecast.chronos_metadata.status === "unavailable";
  const models: string[] = forecast.primary_model === "chronos_small"
    ? [...DAY_AHEAD_MODELS]
    : ["prior_week", "same_weekday_mean", ...omitMini ? [] : ["chronos_mini"]];
  if (eventVersion) models.push("chronos_event");
  const supplement = readWeather(root, forecast);
  const gpu = readPublicationGpu(root, forecast, onGpuError);
  const outlook = readOutlook(root, forecast, supplement);
  const afternoon = readAfternoon(root, day);
  if (outlook?.gpu_sha256 && outlook.gpu_sha256 !== gpu?.content_sha256) {
    throw new Error("Outlook GPU forecast differs from the recorded version");
  }
  type Prediction = Pick<EvaluationRow, "location_id" | "target_at_jst" | "model" | "model_version" | "predicted_count">;
  // An adopted Base forecast is also stored in gpu.json. Score it once at its
  // original issue time, even when the CPU publication was several hours later.
  const baseRows = forecast.rows.filter(row => row.model === "chronos_base");
  if (forecast.primary_model === "chronos_base") {
    if (!gpu || gpu.content_sha256 !== forecast.gpu_sha256 || gpu.revision !== forecast.models?.chronos_base ||
        gpu.input_sha256 !== digest(JSON.stringify(forecast.inputs)) ||
        Date.parse(gpu.issued_at_jst) > Date.parse(cutoff_jst) ||
        baseRows.length !== targets.length * HOURS.length ||
        new Set(baseRows.map(row => row.location_id + ":" + row.target_at_jst)).size !== baseRows.length ||
        baseRows.some(row => {
          const hour = Number(row.target_at_jst.slice(11, 13));
          return row.model_version !== gpu.revision || row.target_at_jst !== hourStart(day, hour) ||
            row.predicted_count !== gpu.predictions[row.location_id]?.[hour];
        })) {
      throw new Error("Adopted Chronos Base forecast differs from the GPU publication");
    }
  } else if (baseRows.length || forecast.gpu_sha256 || forecast.models?.chronos_base) {
    throw new Error("Unexpected Chronos Base rows in a CPU publication");
  }
  const predictions: Prediction[] = forecast.rows.filter(row => row.model !== "chronos_base");
  const issueTimes = new Map<string, number>();
  const add = (model: string, version: string, timestamp: string, rows: readonly Omit<Prediction, "model" | "model_version">[]) => {
    models.push(model);
    issueTimes.set(model, Date.parse(timestamp));
    for (const row of rows) predictions.push({
      model, location_id: row.location_id, target_at_jst: row.target_at_jst,
      predicted_count: row.predicted_count, model_version: version,
    });
  };
  const primary = forecast.primary_model ? { primary_model: forecast.primary_model } : {};
  const origin = forecast.primary_model === "chronos_small" ? "small-" + forecast.models.chronos_small + "-"
    : forecast.primary_model === "chronos_base" ? "base-" + forecast.models?.chronos_base + "-" : "";
  const weatherVersion = supplement?.weather_version ? "v2" : "v1";
  if (supplement) {
    for (const model of ["chronos_weather", "latest"] as const) {
      add(model, model + "-" + weatherVersion + "-" + origin + supplement.model_sha256, supplement.issued_at_jst,
        supplement.rows.map(row => ({ location_id: row.location_id, target_at_jst: row.target_at_jst, predicted_count: row[model] })));
    }
  }
  if (outlook) {
    for (const [model, field] of [["chronos_snow", "chronos_snow"], ["outlook", "latest"]] as const) {
      add(model, model + "-" + weatherVersion + "-" + origin + outlook.snow_model_sha256, outlook.issued_at_jst,
        outlook.rows.map(row => ({ location_id: row.location_id, target_at_jst: row.target_at_jst, predicted_count: row[field] })));
    }
  }
  if (gpu) {
    const counts = Object.keys(gpu.predictions);
    if (counts.length !== targets.length || targets.some(({ camera }) =>
      gpu.predictions[camera.location_id]?.length !== HOURS.length)) {
      throw new Error("Chronos Base forecast has a different location or hour grid");
    }
    add("chronos_base", gpu.revision, gpu.issued_at_jst, counts.flatMap(location_id => HOURS.map(hour => ({
      location_id, target_at_jst: hourStart(day, hour), predicted_count: gpu.predictions[location_id][hour],
    }))));
  }
  const noRoutes = afternoon?.adjustment?.model_version === "toyama-afternoon-v2";
  const afternoonModels = ["afternoon_chronos", "afternoon_weather", "afternoon_roof",
    ...(noRoutes ? [] : ["afternoon_route"])] as const;
  const afternoonPredictions: Prediction[] = afternoon
    ? afternoon.rows.flatMap(row => afternoonModels.map((model, index) => ({
      location_id: row.location_id, target_at_jst: row.target_at_jst, model,
      model_version: model + (noRoutes ? "-v2-" : "-v1-") + afternoon.model_sha256,
      predicted_count: row[(["chronos", "weather", "roof", "latest"] as const)[index]],
    }))) : [];

  const key = (location: string, hour: string, model: string) => JSON.stringify([location, hour, model]);
  const asGrid = (items: Prediction[], expected: number) => {
    const values = new Map(items.map(row => [key(row.location_id, timestampJst(row.target_at_jst), row.model), row]));
    if (values.size !== expected || values.size !== items.length) {
      throw new Error("Expected one prediction per camera, hour, and model");
    }
    return values;
  };
  const forecasts = asGrid(predictions, targets.length * HOURS.length * models.length);
  const afternoonGrid = afternoon
    ? asGrid(afternoonPredictions, targets.length * AFTERNOON_HOURS.length * afternoonModels.length) : undefined;
  const modelVersions = new Map<string, string>();
  function evaluateSlots(hours: readonly number[], selectedModels: readonly string[], grid: Map<string, Prediction>,
                         issued: (model: string) => number) {
    return selection.flatMap(({ location, rows: actual }) => hours.flatMap(hour => {
      const target = hourStart(day, hour);
      const availableForecasts = selectedModels.map(model => {
        const prediction = grid.get(key(location, timestampJst(target), model));
        if (!prediction || !prediction.model_version || (prediction.predicted_count !== null &&
            (!Number.isFinite(prediction.predicted_count) || prediction.predicted_count < 0))) {
          throw new Error(`Invalid prediction for ${location} at ${target} from ${model}`);
        }
        if ((model === "chronos_event" && prediction.model_version !== eventVersion) ||
            (modelVersions.get(model) ?? prediction.model_version) !== prediction.model_version) {
          throw new Error(`Inconsistent version for ${model}`);
        }
        modelVersions.set(model, prediction.model_version);
        return prediction;
      });
      const observation = actual[hour];
      const quality = observation ? String(observation.quality_flag) : NO_ACTUAL;
      const observed = quality === PedestrianQualityFlag.OK ? observation.passing_count as number | null : null;
      const common = observed !== null && availableForecasts.every(row => row.predicted_count !== null);
      return availableForecasts.map((prediction): EvaluationRow => ({
        ...prediction, target_at_jst: target, observed_count: observed, quality_flag: quality,
        absolute_error: observed !== null && prediction.predicted_count !== null
          ? Math.abs(observed - prediction.predicted_count) : null,
        lead_minutes: (Date.parse(target) - issued(prediction.model)) / 60_000,
        is_core_observation_hour: CORE.has(hour),
        in_common_set: common,
      }));
    }));
  }
  const rows = evaluateSlots(HOURS, models, forecasts, model => issueTimes.get(model) ?? issuance);
  const afternoonRows = afternoon && afternoonGrid
    ? evaluateSlots(AFTERNOON_HOURS, afternoonModels, afternoonGrid, () => Date.parse(afternoon.issued_at_jst)) : [];
  const inputs = {
    format: FORMAT, day, issued_at_jst, cutoff_jst, input_id, ...primary,
    forecast_sha256: digest(JSON.stringify(forecast)),
    ...(supplement && { weather_sha256: supplement.content_sha256, weather_issued_at_jst: supplement.issued_at_jst }),
    ...(outlook && { outlook_sha256: outlook.content_sha256, outlook_issued_at_jst: outlook.issued_at_jst }),
    ...(gpu && { gpu_sha256: gpu.content_sha256, gpu_issued_at_jst: gpu.issued_at_jst }),
    ...(afternoon && { afternoon_sha256: afternoon.content_sha256, afternoon_issued_at_jst: afternoon.issued_at_jst }),
    source_page: SOURCE_PAGE, attribution: ATTRIBUTION, scheduled_available_at_jst: scheduled,
    // Repeated failed requests do not generate new versions with the same coverage.
    observations: selection.map(({ rows, ...source }) => source),
  };
  const id = digest(JSON.stringify(inputs));
  const output = join(root, "day-ahead", day, "evaluations");
  const available_camera_days = selection.filter(source => source.receipt !== null).length;
  const score = {
    format: FORMAT, day, evaluation_id: id, ...primary,
    by_model: Object.fromEntries(models.map(model => {
      const group = rows.filter(row => row.model === model);
      return [model, {
        model_version: modelVersions.get(model),
        ...groupMetrics(group),
        by_location: Object.fromEntries(targets.map(({ camera: { location_id } }) =>
          [location_id, groupMetrics(group.filter(row => row.location_id === location_id))])),
      }];
    })),
  };
  const afternoonScore = afternoon && {
    by_model: Object.fromEntries(afternoonModels.map(model => {
      const group = afternoonRows.filter(row => row.model === model);
      const summarize = (slots: readonly EvaluationRow[]) =>
        ({ ...metrics(slots), common: metrics(slots.filter(row => row.in_common_set)) });
      return [model, {
        model_version: modelVersions.get(model),
        ...summarize(group),
        by_location: Object.fromEntries(targets.map(({ camera: { location_id } }) =>
          [location_id, summarize(group.filter(row => row.location_id === location_id))])),
      }];
    })),
  };
  const files = {
    "gold_forecast_evaluation.json": JSON.stringify({
      ...inputs, evaluation_id: id, rows, ...(afternoon && { afternoon_rows: afternoonRows }),
    }, null, 2) + "\n",
    "gold_model_metrics.json": JSON.stringify({
      ...score, ...(afternoonScore && { afternoon_13_23: afternoonScore }),
    }, null, 2) + "\n",
  };
  const status = publishVersion(output, id, asOf, files);
  return { status, day, id, directory: join(output, id), available_camera_days };
}
