import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { hourStart } from "../contracts/constants.js";
import { isIsoDate, isJstTimestamp } from "../contracts/dates.js";
import { PedestrianQualityFlag } from "../contracts/enums.js";
import type { ForecastDay, ForecastModel, ForecastResponse } from "../contracts/forecast.js";

type Document = Record<string, unknown>;
type Count = number | null;
type Grid = Map<string, Count[]>;
type Artifact = Document & { day: string; issued_at_jst: string; content_sha256: string };

const LABELS = {
  prior_week: "前週同時刻",
  same_weekday_mean: "過去4週平均",
  chronos_mini: "Chronos-3 Mini",
  chronos_base: "Chronos-3 Base",
  chronos_event: "前年行事補正版",
} as const;

const HOURS = 24;
const HEX_SHA = /^[a-f0-9]{64}$/;
const EVALUATION_FORMAT = "day-ahead-evaluation-v1";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const artifactHash = (value: unknown) => hash(JSON.stringify(value));
const invalid = (reason: string): never => { throw new Error(reason); };

function document(value: unknown): Document {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid("Invalid forecast object");
  return value as Document;
}

function objects(value: unknown): Document[] {
  if (!Array.isArray(value)) return invalid("Expected forecast rows");
  return value.map(document);
}

function identifier(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,255}$/.test(value)) {
    return invalid("Invalid forecast identifier");
  }
  return value;
}

function digest(value: unknown): string {
  if (typeof value !== "string" || !HEX_SHA.test(value)) return invalid("Invalid forecast hash");
  return value;
}

function count(value: unknown): Count {
  if (value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0)) return value;
  return invalid("Invalid forecast count");
}

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

async function readOptional(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

async function readDocument(path: string) {
  const raw = await readOptional(path);
  return raw === undefined ? undefined : document(JSON.parse(raw));
}

function verifyArtifact(value: Document, day: string, issueDay: string): Artifact {
  const { content_sha256, ...body } = value;
  const issued = body.issued_at_jst;
  if (body.day !== day || !isJstTimestamp(issued) || issued.slice(0, 10) !== issueDay ||
      content_sha256 !== artifactHash(body)) return invalid("Forecast date or hash mismatch");
  return { ...value, day, issued_at_jst: issued, content_sha256 };
}

async function readArtifact(path: string, day: string, issueDay: string) {
  const artifact = await readDocument(path);
  return artifact && verifyArtifact(artifact, day, issueDay);
}

function slots(rows: readonly Document[], day: string, locations: readonly string[], field: string, first = 0): Grid {
  const grid = new Map(locations.map(location => [location, Array<Count>(HOURS).fill(null)]));
  const seen = new Set<string>();
  for (const row of rows) {
    const location = identifier(row.location_id);
    const target = row.target_at_jst;
    const hour = typeof target === "string" ? Number(target.slice(11, 13)) : NaN;
    const series = grid.get(location);
    const key = location + ":" + hour;
    if (!series || !Number.isInteger(hour) || hour < first || hour >= HOURS ||
        target !== hourStart(day, hour) || seen.has(key)) return invalid("Invalid forecast grid");
    seen.add(key);
    series[hour] = count(row[field]);
  }
  if (seen.size !== grid.size * (HOURS - first)) return invalid("Incomplete forecast grid");
  return grid;
}

function sameGrid(a: Grid, b: Grid) {
  return [...a].every(([location, series]) => series.every((value, hour) => value === b.get(location)?.[hour]));
}

async function childDirectories(path: string) {
  try {
    return (await readdir(path, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

async function readObservations(directory: string, baseline: Artifact, locations: readonly string[],
                                modelId: string, baselineGrid: Grid, version: string) {
  const evaluationDir = join(directory, "evaluations");
  const versions = (await childDirectories(evaluationDir) ?? []).filter(id => HEX_SHA.test(id));
  const manifests = await Promise.all(versions.map(async id => {
    const folder = join(evaluationDir, id);
    const manifest = await readDocument(join(folder, "manifest.json"));
    if (manifest?.format !== EVALUATION_FORMAT || manifest.id !== id || !isJstTimestamp(manifest.evaluated_at_jst) ||
        Date.parse(manifest.evaluated_at_jst) <= Date.parse(hourStart(baseline.day, 23))) {
      return invalid("Invalid forecast evaluation manifest");
    }
    return { manifest, folder, evaluatedAt: Date.parse(manifest.evaluated_at_jst) };
  }));
  const latest = manifests.sort((a, b) => b.evaluatedAt - a.evaluatedAt)[0];
  if (!latest) return new Map<string, Count[]>();
  const file = "gold_forecast_evaluation.json";
  const raw = await readFile(join(latest.folder, file), "utf8");
  const evaluation = document(JSON.parse(raw));
  const { rows, afternoon_rows, evaluation_id, ...inputs } = evaluation;
  if (hash(raw) !== document(latest.manifest.sha256)[file] || evaluation_id !== latest.manifest.id ||
      artifactHash(inputs) !== evaluation_id || evaluation.format !== EVALUATION_FORMAT ||
      evaluation.day !== baseline.day || evaluation.issued_at_jst !== baseline.issued_at_jst ||
      evaluation.forecast_sha256 !== artifactHash(baseline)) return invalid("Forecast evaluation does not match the initial forecast");
  const reference = objects(rows).filter(row => row.model === modelId);
  if (reference.some(row => row.model_version !== version ||
      !Object.values(PedestrianQualityFlag).some(flag => flag === row.quality_flag) ||
      (row.observed_count !== null && (row.quality_flag !== PedestrianQualityFlag.OK ||
        typeof row.observed_count !== "number" || !Number.isSafeInteger(row.observed_count))))) {
    return invalid("Invalid evaluated forecast rows");
  }
  if (!sameGrid(baselineGrid, slots(reference, baseline.day, locations, "predicted_count"))) {
    return invalid("Evaluated predictions differ from the initial forecast");
  }
  const measured = slots(reference, baseline.day, locations, "observed_count");
  const receipts = objects(evaluation.observations);
  if (receipts.length !== locations.length) return invalid("Incomplete observation sources");
  const statuses = new Set<string>();
  for (const source of receipts) {
    const location = identifier(source.location);
    const counts = measured.get(location);
    if (!counts || statuses.has(location)) return invalid("Invalid observation location");
    statuses.add(location);
    if (source.status !== "available") {
      if (source.receipt !== null || counts.some(value => value !== null)) return invalid("Unexpected unpublished observation");
      measured.delete(location);
    } else if (source.receipt === null || source.receipt === undefined) {
      return invalid("Missing observation receipt");
    }
  }
  return measured;
}

// Legacy days may have a separate Base run on the same inputs. Only the
// Chronos term changes in rain_daily.predict. Never transfer event offsets.
function replayBase(raw: string, baseline: Artifact, weather: Artifact, outlook: Artifact, gpu: Artifact,
                    mini: Grid, base: Grid, slotsLatest: Grid, rain: Count[]): Grid {
  if (hash(raw) !== weather.model_sha256 || gpu.input_sha256 !== artifactHash(baseline.inputs) ||
      gpu.cutoff_jst !== baseline.cutoff_jst || baseline.annual_event != null ||
      document(outlook.event_decision).decision !== "no_event") return invalid("Incompatible Base replay inputs");
  const model = document(JSON.parse(raw));
  if (model.version !== "toyama-rain-combined-v1" || !isIsoDate(model.first) || !isIsoDate(model.last) ||
      baseline.day < model.first || baseline.day > model.last) return invalid("Incompatible rain model");
  const factors = document(model.factors);
  const adjusted = slots(objects(weather.rows), baseline.day, [...mini.keys()], "chronos_weather");
  const snow = slots(objects(outlook.rows), baseline.day, [...mini.keys()], "factor");
  const score = rain.map(value => value == null ? null : Math.min(1, value));
  const result: Grid = new Map();
  for (const [location, values] of base) {
    const bands = document(factors[location] ?? {});
    result.set(location, values.map((value, h) => {
      const initial = mini.get(location)![h];
      const corrected = adjusted.get(location)![h];
      const factor = snow.get(location)![h];
      if ((value === null) !== (initial === null) || (initial === null) !== (corrected === null) ||
          !factor || (corrected === null ? null : corrected * factor) !== slotsLatest.get(location)![h]) {
        return invalid("Inconsistent correction grid");
      }
      const current = score[h];
      if (value === null || initial === null || corrected === null || h < 5 || current === null) return value;
      // Same-day three-hour smoothing and right-closed bands from rain_blend.forecast_bins.
      const smooth = ((score[h - 1] ?? current) + 2 * current + (score[h + 1] ?? current)) / 4;
      const band = smooth <= .05 ? 0 : smooth <= .3 ? 1 : smooth <= .7 ? 2 : 3;
      const multiplier = count(bands[band] ?? 1);
      if (!multiplier) return invalid("Invalid rain multiplier");
      return count((corrected + (value - initial) * multiplier / 4) * factor);
    }));
  }
  return result;
}

async function readDay(directory: string, initial: Document, expectedDay: string | undefined,
                       ledger: string | undefined): Promise<ForecastDay> {
  const day = initial.day;
  if (!isIsoDate(day) || (expectedDay && expectedDay !== day)) return invalid("Invalid forecast day");
  const previousDay = new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
  const baseline = verifyArtifact(initial, day, previousDay);
  const issued = baseline.issued_at_jst;
  const at = Date.parse(issued);
  const cutoff = baseline.cutoff_jst;
  const primary = baseline.primary_model ?? "chronos_mini";
  if (baseline.schema_version !== 1 || !isJstTimestamp(cutoff) || cutoff.slice(0, 10) !== previousDay ||
      Date.parse(cutoff) > at || (primary !== "chronos_mini" && primary !== "chronos_base") ||
      !Array.isArray(baseline.location_ids) || baseline.location_ids.length === 0) {
    return invalid("Invalid initial forecast metadata");
  }
  const locations = baseline.location_ids.map(identifier);
  if (new Set(locations).size !== locations.length) return invalid("Duplicate forecast location");
  const models = new Map<string, { metadata: ForecastModel; grid: Grid }>();
  const add = (id: string, label: string, issuedAt: string, version: string, grid: Grid) =>
    models.set(id, { metadata: { id, label, issuedAt, version }, grid });
  const rows = objects(baseline.rows);
  const versions = Object.entries(document(baseline.models));
  for (const [model, value] of versions) {
    if (!Object.hasOwn(LABELS, model)) return invalid("Unknown forecast model");
    const version = identifier(value);
    const selected = rows.filter(row => row.model === model);
    if (selected.some(row => row.model_version !== version)) return invalid("Inconsistent forecast model version");
    add(model, LABELS[model as keyof typeof LABELS], issued, version, slots(selected, day, locations, "predicted_count"));
  }
  if (rows.length !== versions.length * locations.length * HOURS) return invalid("Unexpected forecast rows");
  const initialPrimary = models.get(primary);
  if (!initialPrimary || (primary === "chronos_mini" && (models.has("chronos_base") || baseline.gpu_sha256 !== undefined))) {
    return invalid("Initial forecast is missing the adopted model");
  }

  const [weather, outlook] = await Promise.all(
    ["gold_weather.json", "gold_outlook.json"].map(name => readArtifact(join(directory, name), day, previousDay)),
  );
  // A damaged optional comparison must not invalidate a published Mini forecast.
  let gpu: Artifact | undefined;
  let comparisonUnavailable = false;
  try {
    gpu = await readArtifact(join(directory, "gpu.json"), day, previousDay);
    if (gpu) {
      const baseCutoff = gpu.cutoff_jst;
      if (gpu.model !== "amazon/chronos-3-base" || !isJstTimestamp(baseCutoff) ||
          baseCutoff.slice(0, 10) !== previousDay || Date.parse(baseCutoff) > Date.parse(gpu.issued_at_jst)) {
        return invalid("Invalid Base forecast metadata");
      }
      const inputHash = digest(gpu.input_sha256);
      const revision = identifier(gpu.revision);
      const predictions = document(gpu.predictions);
      if (Object.keys(predictions).length !== locations.length) return invalid("Invalid Base location grid");
      const grid: Grid = new Map(locations.map(location => {
        const series = predictions[location];
        if (!Array.isArray(series) || series.length !== HOURS) return invalid("Invalid Base hour grid");
        return [location, series.map(count)];
      }));
      if (primary === "chronos_base" && (gpu.content_sha256 !== baseline.gpu_sha256 ||
          inputHash !== artifactHash(baseline.inputs) || Date.parse(gpu.issued_at_jst) > Date.parse(cutoff) ||
          revision !== initialPrimary.metadata.version || !sameGrid(initialPrimary.grid, grid))) {
        return invalid("Adopted Base predictions do not match the GPU forecast");
      }
      add("chronos_base", LABELS.chronos_base, gpu.issued_at_jst, revision, grid);
    } else if (primary === "chronos_base") {
      return invalid("Missing adopted Base forecast");
    }
  } catch (error) {
    if (primary === "chronos_base" || outlook?.gpu_sha256 != null) throw error;
    comparisonUnavailable = true;
  }
  const matchingSupplement = (artifact: Artifact, earliest: string) =>
    artifact.baseline_sha256 === baseline.content_sha256 && (artifact.primary_model ?? "chronos_mini") === primary &&
    Date.parse(artifact.issued_at_jst) >= Date.parse(earliest);
  if (weather) {
    if (!matchingSupplement(weather, issued) || weather.gpu_sha256 !== baseline.gpu_sha256) {
      return invalid("Weather supplement does not match the initial forecast");
    }
    add("weather", "降水・行事版", weather.issued_at_jst, digest(weather.model_sha256),
      slots(objects(weather.rows), day, locations, "latest"));
  }
  if (outlook) {
    if (!weather || !matchingSupplement(outlook, weather.issued_at_jst) ||
        outlook.weather_sha256 !== weather.content_sha256 ||
        (outlook.gpu_sha256 != null && outlook.gpu_sha256 !== gpu?.content_sha256) ||
        (primary === "chronos_base" && outlook.gpu_sha256 !== baseline.gpu_sha256)) {
      return invalid("Outlook does not match the weather supplement");
    }
    add("outlook", "雨・雪・行事の補正版", outlook.issued_at_jst, digest(outlook.snow_model_sha256),
      slots(objects(outlook.rows), day, locations, "latest"));
  }

  if (ledger) {
    const afternoonDir = join(ledger, "intraday", day);
    const afternoon = await readArtifact(join(afternoonDir, "gold_afternoon.json"), day, day);
    if (afternoon) {
      const intradayHash = digest(afternoon.intraday_sha256);
      const intraday = await readDocument(join(afternoonDir, intradayHash + ".json"));
      if (!intraday || artifactHash(intraday) !== intradayHash || intraday.kind !== "intraday" ||
          intraday.target_day_jst !== day || !isJstTimestamp(intraday.issued_at_jst) ||
          intraday.issued_at_jst.slice(0, 10) !== day || !afternoon.issued_at_jst.startsWith(day + "T12:") ||
          Date.parse(intraday.issued_at_jst) > Date.parse(afternoon.issued_at_jst)) {
        return invalid("Afternoon forecast does not match its intraday update");
      }
      const afternoonRows = objects(afternoon.rows);
      const intradayRows = objects(intraday.rows)
        .filter(row => typeof row.target_at_jst === "string" && Number(row.target_at_jst.slice(11, 13)) >= 13);
      if (!sameGrid(slots(afternoonRows, day, locations, "chronos", 13),
                    slots(intradayRows, day, locations, "predicted_count", 13))) {
        return invalid("Afternoon predictions do not match their baseline");
      }
      add("afternoon_route", "当日午後版", afternoon.issued_at_jst, digest(afternoon.model_sha256),
        slots(afternoonRows, day, locations, "latest", 13));
    }
  }

  const evaluatedModel = models.has("prior_week") ? "prior_week" : primary;
  const observedSource = evaluatedModel === primary ? initialPrimary : models.get(evaluatedModel)!;
  const observations = await readObservations(directory, baseline, locations, evaluatedModel,
    observedSource.grid, observedSource.metadata.version);
  const latest = models.get("outlook") ?? models.get("weather") ?? models.get("chronos_event") ?? initialPrimary;
  const rain = Array.isArray(weather?.rain) && weather.rain.length === HOURS ? weather.rain.map(count) : undefined;
  const base = models.get("chronos_base");
  let replayUnavailable = false;
  if (primary === "chronos_mini" && weather && outlook && rain && gpu && base) {
    // An optional replay cannot invalidate a verified publication or other days.
    try {
      const raw = await readOptional(join(directory, "rain-model.json"));
      if (raw !== undefined) {
        const grid = replayBase(raw, baseline, weather, outlook, gpu, initialPrimary.grid, base.grid, latest.grid, rain);
        add("base_replay", "Base 補正版（ローカル再計算）", gpu.issued_at_jst, base.metadata.version, grid);
      }
    } catch {
      replayUnavailable = true;
    }
  }
  const publication = { metadata: { ...latest.metadata, id: "latest", label: "発行版" }, grid: latest.grid };
  // The last supplement is already represented by latest. Keep the raw primary
  // as a separate option even on days without a supplement.
  const modelList = [publication, ...[...models.values()].filter(m => m !== latest || m === initialPrimary)];
  return {
    day, primary, publishedAs: latest.metadata.id, comparisonUnavailable, replayUnavailable, rain,
    models: modelList.map(model => model.metadata),
    sites: locations.map(locationId => ({
      locationId,
      observations: observations.get(locationId) ?? null,
      predictions: Object.fromEntries(modelList.map(({ metadata, grid }) => [metadata.id, grid.get(locationId)!])),
    })),
  };
}

export async function readLocalForecast(root?: string): Promise<ForecastResponse> {
  if (root === undefined) return { days: [] };
  const direct = await readDocument(join(root, "gold_forecast.json"));
  if (direct) return { days: [await readDay(root, direct, undefined, undefined)] };
  const ledger = join(root, "day-ahead");
  const dates = await childDirectories(ledger);
  if (!dates) return invalid("Expected a forecast directory or an extracted ledger");
  const days: ForecastDay[] = [];
  for (const date of dates.filter(isIsoDate).reverse()) {
    const directory = join(ledger, date);
    const initial = await readDocument(join(directory, "gold_forecast.json"));
    if (initial) days.push(await readDay(directory, initial, date, root));
  }
  return { days };
}
