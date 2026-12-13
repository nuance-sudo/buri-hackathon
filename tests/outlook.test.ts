import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import iconv from "iconv-lite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hourStart } from "../src/contracts/constants.js";
import { annualForDay } from "../src/passages/annual-events.js";
import { dayAheadInputs, issueTomorrow, readDayAhead } from "../src/passages/day-ahead.js";
import { evaluateDay } from "../src/passages/evaluate.js";
import { readGpu } from "../src/passages/gpu.js";
import type { Gpu } from "../src/passages/gpu.js";
import { AFTERNOON_HOURS, issueAfternoon, issueOutlook, readAfternoon, readOutlook } from "../src/passages/outlook.js";
import { digest, rangeTargets, saveReceipt } from "../src/passages/receipts.js";
import { updateToday } from "../src/passages/update-today.js";
import type { Predict } from "../src/passages/update-today.js";
import { issueWeather, readWeather } from "../src/passages/weather-daily.js";

vi.mock("../src/passages/gpu.js", () => ({ readGpu: vi.fn() }));
vi.mock("../src/passages/annual-events.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/passages/annual-events.js")>(),
  annualForDay: vi.fn(),
}));

const previous = "2026-12-13";
const day = "2026-12-14";
const night = previous + "T21:10:00+09:00";
const noon = day + "T12:10:00+09:00";
const hours = Array.from({ length: 24 }, (_, hour) => hour);
const cameras = ["14", "15"].map(location_id => ({ location_id, supports_attributes: false }));
const predict: Predict = ({ contexts, horizon }) => ({
  metadata: { revision: "synthetic" },
  predictions: Object.fromEntries(Object.entries(contexts).map(([id, data]) =>
    [id, Array(horizon).fill(data.some(value => value !== null) ? 100 : null)])),
});

function gpuFixture(decisions: Gpu["decisions"]): Gpu {
  return {
    day, issued_at_jst: previous + "T18:11:00.000000+09:00",
    cutoff_jst: previous + "T18:10:00.000000+09:00",
    input_sha256: "a".repeat(64), content_sha256: "b".repeat(64),
    revision: "base-test-revision", decider_revision: "decider-test-revision",
    decisions, predictions: { "14": Array(24).fill(118), "15": Array(24).fill(null) },
    gpu: "test device", seconds: 2, model: "amazon/chronos-3-base", sources: {},
  };
}

type SnowPredict = NonNullable<Parameters<typeof issueOutlook>[4]>;
const snow: SnowPredict = (_, { base, weather_inputs }) => ({
  status: "published", weather_inputs,
  rows: Object.entries(base).flatMap(([location_id, values]) => hours.map(hour => ({
    location_id, hour, base: values[hour], latest: values[hour] === null ? null : values[hour] * (hour < 5 ? 1 : 0.75),
    group: "snow", factor: hour < 5 ? 1 : 0.75,
  }))),
});

type AfternoonPredict = NonNullable<Parameters<typeof issueAfternoon>[5]>;
const afternoon: AfternoonPredict = (_, { chronos, weather_inputs }) => ({
  status: "published", weather_inputs, route_slots: 0,
  rows: Object.entries(chronos).flatMap(([location_id, values]) => AFTERNOON_HOURS.map(hour => {
    const count = values[hour];
    return { location_id, hour, chronos: count, weather: count === null ? null : count + 2,
      roof: count === null ? null : count + 3, latest: count === null ? null : count + 4,
      method: "roof", setting: "covered", weather_method: "morning_forecast", route_share: null };
  })),
});

describe("operational outlook supplements", () => {
  let root: string;
  let now: () => number;
  const dir = () => join(root, "day-ahead", day);
  const afternoonDir = () => join(root, "intraday", day);
  const baseline = () => readDayAhead(root, day);
  const outlook = () => readOutlook(root, baseline(), readWeather(root, baseline()));

  function receive(date: string, fetched: string, count: number) {
    const [target] = rangeTargets({ from: date, to: date }, [cameras[0]]);
    const csv = iconv.encode([
      ["項目", "データ名", ...hours.map(() => "")],
      ["時間", "", ...hours.map(hour => hour + ":00")],
      ["人流", "通行人数", ...hours.map(() => count)],
    ].map(row => row.join(",")).join("\r\n"), "cp932");
    saveReceipt(root, target, { status: "available", http_status: 200 }, fetched, csv);
  }

  async function publishNight(missing?: number) {
    issueTomorrow({ root, cameras, predict, now, annualRoot: root });
    writeFileSync(join(root, "day-ahead", "weather-model.json"), "{}");
    const init = Date.parse(previous + "T06:00:00Z");
    const raw = JSON.stringify({
      latitude: 36.7, longitude: 137.21, utc_offset_seconds: 0,
      hourly_units: { precipitation: "mm" },
      hourly: {
        time: Array.from({ length: 48 }, (_, i) => new Date(init + 3_600_000 * i).toISOString().slice(0, 16)),
        precipitation: Array.from({ length: 48 }, (_, i) => i === (missing ?? -100) + 10 ? null : 1),
      },
    });
    return await issueWeather(root, day, cameras, now, false, vi.fn(async () => new Response(raw)),
      (_, { chronos }) => chronos);
  }

  async function publishNoon() {
    now = () => Date.parse(noon);
    receive(previous, day + "T07:00:00+09:00", 105);
    await updateToday({ root, cameras, predict, now, offline: true });
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pulse-outlook-"));
    now = () => Date.parse(night);
    vi.mocked(readGpu).mockReset();
    vi.mocked(annualForDay).mockReset();
    mkdirSync(join(root, "day-ahead"));
    writeFileSync(join(root, "day-ahead", "snow-model.json"), "{}");
    writeFileSync(join(root, "day-ahead", "pm-model.json"), "{}");
    receive("2026-12-12", previous + "T11:00:00+09:00", 112);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("publishes snow and preserves initial and rain artifacts byte-for-byte on retry", async () => {
    await publishNight();
    const original = ["gold_forecast.json", "gold_weather.json"].map(file => readFileSync(join(dir(), file), "utf8"));
    const raw = { synthetic: 1 };
    writeFileSync(join(dir(), "snow-inputs.json"), JSON.stringify(raw));
    const run = vi.fn<SnowPredict>(snow);
    expect(issueOutlook(root, day, now, true, run)).toMatchObject({ status: "published", snow_slots: 19, available: 24 });
    expect(run.mock.calls[0][1]).toMatchObject({ offline: true, weather_inputs: raw });
    expect(outlook()?.rows.find(r => r.location_id === "14" && r.target_at_jst === hourStart(day, 14)))
      .toMatchObject({ latest: 75, chronos_snow: 75, method: "chronos_snow" });
    expect(outlook()?.rows.find(r => r.location_id === "15" && r.target_at_jst === hourStart(day, 14))?.latest).toBeNull();
    now = () => Date.parse(previous + "T22:10:00+09:00");
    expect(issueOutlook(root, day, now, true, run)).toMatchObject({ status: "unchanged" });
    expect(run).toHaveBeenCalledTimes(1);
    expect(["gold_forecast.json", "gold_weather.json"].map(file => readFileSync(join(dir(), file), "utf8"))).toEqual(original);
  });

  it("preserves the original Mini forecast at hours with no rain input", async () => {
    await publishNight(5);
    expect(issueOutlook(root, day, now, true, snow)).toMatchObject({ snow_slots: 18 });
    expect(outlook()?.rows.find(r => r.location_id === "14" && r.target_at_jst === hourStart(day, 5)))
      .toMatchObject({ latest: 100, chronos_snow: 100, method: "chronos_mini", factor: 1 });
  });

  it.each([
    ["burikaigi", "outdoor", "skip_annual", 75],
    ["burikaigi", "unknown", "keep_annual", 140],
    ["burikaigi", "indoor", "keep_annual", 140],
    ["sanno", "outdoor", "keep_annual", 140],
  ])("handles annual event precedence for %s and a current %s label", async (series_id, setting, decision, expected) => {
    vi.mocked(annualForDay).mockReturnValue({
      series_id, day_index: 1, profile_sha256: digest("fixture"), offsets: { "14": hours.map(() => 40) },
    });
    vi.mocked(readGpu).mockReturnValue(gpuFixture({
      previous: { setting: "indoor", format: "seated" }, current: { setting, format: "unknown" },
    }));
    await publishNight();
    expect(issueOutlook(root, day, now, true, snow)).toMatchObject({ event_decision: decision });
    expect(outlook()?.rows.find(r => r.location_id === "14" && r.target_at_jst === hourStart(day, 14))?.latest).toBe(expected);
  });

  it.each([
    ["indoor", "keep_annual", 158],
    ["outdoor", "skip_annual", 88.5],
  ])("uses Base for snow and overnight fallback with a current %s event setting", async (setting, decision, expected) => {
    vi.mocked(annualForDay).mockReturnValue({
      series_id: "burikaigi", day_index: 1, profile_sha256: digest("fixture"), offsets: { "14": hours.map(() => 40) },
    });
    const gpu = gpuFixture({ previous: { setting: "indoor", format: "seated" }, current: { setting, format: "unknown" } });
    gpu.input_sha256 = digest(JSON.stringify(dayAheadInputs(root, cameras, previous, night).inputs));
    vi.mocked(readGpu).mockReturnValue(gpu);
    await publishNight(5);
    expect(baseline()).toMatchObject({ primary_model: "chronos_base", gpu_sha256: gpu.content_sha256 });
    expect(issueOutlook(root, day, now, true, snow)).toMatchObject({
      event_decision: decision, primary_model: "chronos_base", available: 24,
    });
    const artifact = outlook()!;
    expect(artifact).toMatchObject({ primary_model: "chronos_base", gpu_sha256: gpu.content_sha256 });
    for (const hour of [4, 5]) {
      expect(artifact.rows.find(r => r.location_id === "14" && r.target_at_jst === hourStart(day, hour)))
        .toMatchObject({ method: "chronos_base", latest: 118, chronos_snow: 118 });
    }
    expect(artifact.rows.find(r => r.location_id === "14" && r.target_at_jst === hourStart(day, 14)))
      .toMatchObject({ latest: expected, chronos_snow: 88.5, chronos_weather: 118 });
    await publishNoon();
    const run = vi.fn<AfternoonPredict>(afternoon);
    issueAfternoon(root, day, cameras, now, true, run);
    expect(run.mock.calls[0][1].chronos["14"][13]).toBe(100);
  });

  it("reports a damaged optional GPU input without losing Mini weather or evaluation", async () => {
    await publishNight();
    vi.mocked(readGpu).mockImplementation(() => { throw new Error("GPU digest mismatch"); });
    const report = vi.fn();
    expect(issueOutlook(root, day, now, true, snow, report)).toMatchObject({
      status: "published", primary_model: "chronos_mini", available: 24,
    });
    expect(outlook()?.gpu_sha256).toBeNull();
    const evaluated = evaluateDay({ root, cameras, forecast: baseline(), onGpuError: report,
      now: () => Date.parse("2026-12-15T01:10:00+09:00") });
    expect(evaluated.status).toBe("evaluated");
    expect(report).toHaveBeenCalledTimes(2);
  });

  it("reads an earlier Mini outlook without primary model metadata", async () => {
    await publishNight();
    issueOutlook(root, day, now, true, snow);
    const { content_sha256: _hash, primary_model: _primary, ...body } = outlook()!;
    const legacy = JSON.stringify({ ...body, content_sha256: digest(JSON.stringify(body)) });
    const file = join(dir(), "gold_outlook.json");
    writeFileSync(file, legacy);
    expect(issueOutlook(root, day, now, true, snow)).toMatchObject({ status: "unchanged" });
    expect(readFileSync(file, "utf8")).toBe(legacy);
  });

  it("keeps first forecasts when there is no rain forecast or a weather source is invalid", async () => {
    issueTomorrow({ root, cameras, predict, now });
    expect(issueOutlook(root, day, now, true, snow)).toMatchObject({ status: "no_rain_forecast" });
    await publishNight();
    const run: SnowPredict = (model, payload) => {
      const result = snow(model, payload);
      result.rows[5].latest = null;
      return result;
    };
    expect(() => issueOutlook(root, day, now, true, run)).toThrow("Invalid snow forecast");
    expect(outlook()).toBeUndefined();
  });

  it("uses the separately versioned intraday source, preserves gaps and refuses a future clock", async () => {
    await publishNoon();
    const run = vi.fn<AfternoonPredict>(afternoon);
    const baselineBytes = readFileSync(join(afternoonDir(), "latest.json"), "utf8");
    expect(issueAfternoon(root, day, cameras, now, true, run)).toMatchObject({ status: "published", available: 11 });
    expect(readFileSync(join(afternoonDir(), "latest.json"), "utf8")).toBe(baselineBytes);
    const artifact = readAfternoon(root, day)!;
    expect(artifact.rows).toHaveLength(22);
    expect(artifact.rows[0]).toMatchObject({ hour: 13, chronos: 100, weather: 102, roof: 103, latest: 104 });
    expect(artifact.rows.at(-1)).toMatchObject({ hour: 23, chronos: null, latest: null });
    expect(issueAfternoon(root, day, cameras, now, true, run)).toMatchObject({ status: "unchanged" });
    now = () => Date.parse(day + "T13:00:00+09:00");
    expect(issueAfternoon(root, day, cameras, now, true, run)).toBeUndefined();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("aborts when afternoon inference completes after the noon hour", async () => {
    await publishNoon();
    const late: AfternoonPredict = (model, input) => {
      now = () => Date.parse(day + "T13:00:00+09:00");
      return afternoon(model, input);
    };
    expect(() => issueAfternoon(root, day, cameras, () => now(), true, late)).toThrow("Noon issue window");
    expect(readAfternoon(root, day)).toBeUndefined();
  });

  it("evaluates Base with its own lead time and afternoon methods only on 13–23 JST", async () => {
    vi.mocked(readGpu).mockReturnValue(gpuFixture({}));
    await publishNight();
    issueOutlook(root, day, now, true, snow);
    await publishNoon();
    issueAfternoon(root, day, cameras, now, true, afternoon);
    const actualAt = "2026-12-15T01:10:00+09:00";
    receive(day, actualAt, 120);
    const result = evaluateDay({ root, cameras, forecast: baseline(), now: () => Date.parse(actualAt) });
    if (result.directory === undefined) throw new Error("Expected evaluation");
    const summary = JSON.parse(readFileSync(join(result.directory, "gold_model_metrics.json"), "utf8"));
    const details = JSON.parse(readFileSync(join(result.directory, "gold_forecast_evaluation.json"), "utf8"));
    expect(summary.by_model.chronos_base.all_24.mae).toBe(2);
    expect(summary.by_model.chronos_snow.all_24.predicted).toBe(24);
    expect(details.rows.find((r: { model: string }) => r.model === "chronos_base").lead_minutes).toBe(349);
    expect(summary.afternoon_13_23.by_model.afternoon_route).toMatchObject({ slots: 22, matched: 11, mae: 16 });
    expect(details.afternoon_rows).toHaveLength(22 * 4);
    expect(details.afternoon_rows[0].lead_minutes).toBe(50);
    expect(summary.by_model.afternoon_route).toBeUndefined();
  });

  it("rejects a corrupt immutable revision", async () => {
    await publishNight();
    issueOutlook(root, day, now, true, snow);
    const path = join(dir(), "gold_outlook.json");
    const old = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...old, issued_at_jst: "2026-12-15T12:34:56.000000+09:00" }));
    expect(outlook).toThrow("hash or date mismatch");
  });
});
