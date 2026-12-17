import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { digest, rangeTargets, saveReceipt } from "../src/passages/receipts.js";
import type { Predict } from "../src/passages/update-today.js";
import { alignRun, issueWeather, readWeather } from "../src/passages/weather-daily.js";

vi.mock("../src/passages/gpu.js", () => ({ readGpu: vi.fn() }));
vi.mock("../src/passages/annual-events.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/passages/annual-events.js")>(),
  annualForDay: vi.fn(),
}));

const prior = "2026-12-13";
const day = "2026-12-14";
const evaluateAt = "2026-12-15T02:00:00+09:00";
const baselineAt = prior + "T20:00:00+09:00";
const weatherAt = prior + "T21:10:00+09:00";
const hours = Array.from({ length: 24 }, (_, hour) => hour);
const cameras = ["07", "08", "19"].map(location_id => ({ location_id, supports_attributes: false }));

function measurement(count: number) {
  return iconv.encode([
    ["項目", "データ名", ...hours.map(() => "")],
    ["時間", "", ...hours.map(hour => hour + ":00")],
    ["人流", "通行人数", ...hours.map(() => count)],
  ].map(row => row.join(",")).join("\r\n"), "cp932");
}

const initialPredict: Predict = ({ contexts, horizon }) => ({
  metadata: { model: "amazon/chronos-3-small", revision: "chronos-test" },
  predictions: Object.fromEntries(Object.entries(contexts).map(([id, history]) => [
    id, Array.from({ length: horizon }, () => history.some(value => value !== null) ? 50 : null),
  ])),
});
type Request = NonNullable<Parameters<typeof issueWeather>[5]>;
type Blend = NonNullable<Parameters<typeof issueWeather>[6]>;
const weatherPredict: Blend = (_, { chronos }) => Object.fromEntries(Object.entries(chronos).map(([id, row]) =>
  [id, row.map(value => value === null ? null : value + 20)]));

function sampleRun(hour: "06" | "03" = "06", issueDay = prior) {
  const run_utc = issueDay + "T" + hour + ":00";
  const start = Date.parse(run_utc + "Z");
  const first = 16 - Number(hour);
  const raw = JSON.stringify({
    utc_offset_seconds: 0,
    latitude: 36.7,
    longitude: 137.21,
    hourly_units: { precipitation: "mm" },
    hourly: {
      time: Array.from({ length: 48 }, (_, h) => new Date(start + 3600000 * h).toISOString().slice(0, 16)),
      precipitation: Array.from({ length: 48 }, (_, h) =>
        h === first + 5 ? 0 : h === first + 6 ? null : h / 10),
    },
  });
  return {
    url: "https://single-runs-api.open-meteo.com/v1/forecast?latitude=36.7&longitude=137.21&hourly=precipitation&run=" +
      run_utc + "&models=jma_msm&forecast_days=2",
    run_utc, raw, fetched_at_jst: issueDay + "T21:10:00+09:00", sha256: digest(raw),
  };
}

describe("weather supplement", () => {
  let root: string;
  let clock: number;
  const baselines = () => join(root, "day-ahead", day, "gold_forecast.json");
  const weatherFile = () => join(root, "day-ahead", day, "gold_weather.json");
  const forecast = () => readDayAhead(root, day);
  const event = vi.mocked(annualForDay);
  const request = vi.fn<Request>();
  const predict = vi.fn<Blend>(weatherPredict);

  const receive = (date: string, fetched: string, count: number) => {
    for (const target of rangeTargets({ from: date, to: date }, cameras.slice(0, 2))) {
      saveReceipt(root, target, { status: "available", http_status: 200 }, fetched, measurement(count));
    }
  };
  const publishBaseline = () => issueTomorrow({
    root, cameras, predict: initialPredict, now: () => Date.parse(baselineAt),
  });
  const publishWeather = (offline = false) => issueWeather(root, day, cameras, () => clock, offline, request, predict);
  const weather = () => {
    const artifact = readWeather(root, forecast());
    if (!artifact) throw new Error("Expected a published weather supplement");
    return artifact;
  };
  const row = (site: string, hour: number) => weather().rows.find(item =>
    item.location_id === site && item.target_at_jst === hourStart(day, hour));

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pulse-weather-daily-"));
    clock = Date.parse(weatherAt);
    event.mockReset();
    vi.mocked(readGpu).mockReset();
    request.mockReset().mockImplementation(async () => new Response(sampleRun().raw));
    predict.mockReset().mockImplementation(weatherPredict);
    receive("2026-12-07", prior + "T10:00:00+09:00", 15);
    receive("2026-12-12", prior + "T19:00:00+09:00", 25);
    publishBaseline();
    writeFileSync(join(root, "day-ahead", "weather-model.json"), "{}");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("aligns precipitation by the end of the hour, including 23:00 JST", () => {
    const rain = alignRun(day, sampleRun(), weatherAt);
    expect(rain).toHaveLength(24);
    expect(rain[0]).toBe(1); // 01:00 JST on the target day, 16:00 UTC on the issue day.
    expect(rain[5]).toBe(0);
    expect(rain[6]).toBeNull();
    expect(rain[23]).toBe(3.3); // Midnight JST on the following day, 15:00 UTC.
    expect(() => alignRun(day, sampleRun(), prior + "T21:00:00+09:00")).toThrow("late forecast run");
    expect(() => alignRun(day, { ...sampleRun(), fetched_at_jst: day + "T00:00:00+09:00" },
      day + "T00:05:00+09:00")).toThrow("late forecast run");
  });

  it("publishes a separate supplement using the first issue's observations and keeps gaps", async () => {
    const original = readFileSync(baselines(), "utf8");
    receive("2026-12-12", prior + "T20:30:00+09:00", 99);
    for (const [target, issueDay] of [["2026-12-12", "2026-12-11"], ["2026-12-13", "2026-12-12"]]) {
      const directory = join(root, "day-ahead", target);
      mkdirSync(directory);
      writeFileSync(join(directory, "weather-run.json"), JSON.stringify(sampleRun("06", issueDay)));
    }
    expect(await publishWeather()).toMatchObject({ status: "published", day, available: 48 });
    expect(request.mock.calls.map(([url]) => url)).toEqual([sampleRun().url]);
    const [, payload] = predict.mock.calls[0];
    expect(payload.contexts["07"]).toHaveLength(672);
    expect(payload.contexts["07"].at(-1)).toBe(25);
    expect(payload.contexts["19"].every(value => value === null)).toBe(true);
    expect(payload.chronos["07"]).toEqual(hours.map(() => 50));
    expect(payload.rain).toEqual(alignRun(day, sampleRun(), weatherAt));
    expect(payload.history).toEqual({
      "2026-12-12": alignRun("2026-12-12", sampleRun("06", "2026-12-11"), baselineAt),
      "2026-12-13": alignRun("2026-12-13", sampleRun("06", "2026-12-12"), baselineAt),
    });
    expect(weather()).toMatchObject({
      issued_at_jst: prior + "T21:10:00.000000+09:00",
      baseline_sha256: forecast().content_sha256,
      model_sha256: digest("{}"),
      weather_version: "toyama-chronos-weather-v2",
      run: { run_utc: sampleRun().run_utc, sha256: sampleRun().sha256 },
    });
    expect(row("07", 4)).toMatchObject({ method: "chronos_small", latest: 50 });
    expect(row("07", 5)).toMatchObject({ method: "chronos_weather", latest: 70 });
    expect(row("07", 6)).toMatchObject({ method: "chronos_small", latest: 50 });
    expect(row("19", 7)).toMatchObject({ latest: null, chronos_weather: null });
    expect(readFileSync(baselines(), "utf8")).toBe(original);

    const update = readFileSync(weatherFile(), "utf8");
    clock += 15 * 60_000;
    expect(await publishWeather()).toMatchObject({ status: "unchanged", issued_at_jst: weather().issued_at_jst });
    expect(readFileSync(weatherFile(), "utf8")).toBe(update);
    expect(request).toHaveBeenCalledTimes(1);
    expect(predict).toHaveBeenCalledTimes(1);
  });

  it("rejects bridge-day rain received after the bridge day started", async () => {
    const directory = join(root, "day-ahead", prior);
    mkdirSync(directory);
    const late = { ...sampleRun("06", "2026-12-12"), fetched_at_jst: prior + "T00:01:00+09:00" };
    writeFileSync(join(directory, "weather-run.json"), JSON.stringify(late));
    await expect(publishWeather()).rejects.toThrow("late forecast run");
    expect(predict).not.toHaveBeenCalled();
    expect(existsSync(weatherFile())).toBe(false);
  });

  it("uses the next forecast run after a 404 and skips collection offline", async () => {
    expect(await publishWeather(true)).toMatchObject({ status: "no_forecast", day });
    expect(request).not.toHaveBeenCalled();
    expect(existsSync(weatherFile())).toBe(false);
    request.mockResolvedValueOnce(new Response(null, { status: 404 }));
    request.mockResolvedValueOnce(new Response(sampleRun("03").raw));
    expect(await publishWeather()).toMatchObject({ status: "published", run_utc: sampleRun("03").run_utc });
    expect(request.mock.calls.map(([url]) => url)).toEqual([sampleRun().url, sampleRun("03").url]);
    const { run, issued_at_jst } = weather();
    expect(alignRun(day, run, issued_at_jst)[23]).toBe(3.6);
  });

  it("reuses the received forecast when retrying a failed blend before midnight", async () => {
    const original = readFileSync(baselines(), "utf8");
    predict.mockImplementationOnce(() => { throw new Error("synthetic model failure"); });
    await expect(publishWeather()).rejects.toThrow("synthetic model failure");
    expect(existsSync(weatherFile())).toBe(false);
    expect(readFileSync(baselines(), "utf8")).toBe(original);
    clock += 10 * 60_000;
    expect(await publishWeather(true)).toMatchObject({
      status: "published", issued_at_jst: prior + "T21:20:00.000000+09:00",
    });
    expect(weather().run.fetched_at_jst).toBe(prior + "T21:10:00.000000+09:00");
    expect(request).toHaveBeenCalledTimes(1);
    expect(predict).toHaveBeenCalledTimes(2);
  });

  it("uses the annual event prediction only at its eligible locations and times", async () => {
    rmSync(baselines());
    event.mockReturnValue({
      series_id: "burikaigi", day_index: 1, profile_sha256: "a".repeat(64),
      offsets: { "07": hours.map(hour => hour >= 9 && hour <= 19 ? 5 : 0) },
    });
    publishBaseline();
    await publishWeather();
    expect(row("07", 8)).toMatchObject({ chronos_weather: 70, method: "chronos_weather", latest: 70 });
    expect(row("07", 9)).toMatchObject({ chronos_weather: 70, method: "chronos_event", latest: 55 });
    expect(row("07", 19)).toMatchObject({ chronos_weather: 70, method: "chronos_event", latest: 55 });
    expect(row("07", 20)).toMatchObject({ chronos_weather: 70, method: "chronos_weather", latest: 70 });
    expect(row("08", 9)).toMatchObject({ chronos_weather: 70, method: "chronos_weather", latest: 70 });
  });

  it("uses Small for rain and overnight even with a matching GPU artifact", async () => {
    rmSync(baselines());
    const { inputs } = dayAheadInputs(root, cameras, prior, baselineAt);
    const gpu: Gpu = {
      day, issued_at_jst: prior + "T18:15:00+09:00", cutoff_jst: prior + "T18:10:00+09:00",
      input_sha256: digest(JSON.stringify(inputs)), content_sha256: digest("synthetic GPU forecast"),
      model: "amazon/chronos-3-base", revision: "base-fixture", decider_revision: "decider-fixture",
      sources: {}, decisions: {}, gpu: "synthetic", seconds: 1,
      predictions: { "07": Array(24).fill(110), "08": Array(24).fill(120), "19": Array(24).fill(null) },
    };
    vi.mocked(readGpu).mockReturnValue(gpu);
    expect(publishBaseline()).toMatchObject({ primary_model: "chronos_small" });
    const initial = readFileSync(baselines(), "utf8");
    expect(await publishWeather()).toMatchObject({ status: "published", primary_model: "chronos_small" });
    expect(predict.mock.calls[0][1].chronos["07"]).toEqual(Array(24).fill(50));
    expect(weather()).not.toHaveProperty("gpu_sha256");
    expect(row("07", 4)).toMatchObject({ method: "chronos_small", latest: 50 });
    expect(row("07", 5)).toMatchObject({ method: "chronos_weather", latest: 70 });
    expect(row("07", 6)).toMatchObject({ method: "chronos_small", latest: 50 });
    expect(row("19", 8)).toMatchObject({ method: "chronos_weather", latest: null });
    expect(readFileSync(baselines(), "utf8")).toBe(initial);
    const { content_sha256: _hash, ...body } = weather();
    const updated = { ...body, gpu_sha256: digest("different GPU forecast") };
    writeFileSync(weatherFile(), JSON.stringify({ ...updated, content_sha256: digest(JSON.stringify(updated)) }));
    expect(() => weather()).toThrow("Weather supplement mismatch");
  });

  it("reads an earlier Mini weather publication without primary-model metadata", async () => {
    const { content_sha256: _forecastHash, primary_model: _primary, ...baseline } = forecast();
    baseline.models.chronos_mini = baseline.models.chronos_small;
    delete baseline.models.chronos_small;
    for (const row of baseline.rows) if (row.model === "chronos_small") row.model = "chronos_mini";
    writeFileSync(baselines(), JSON.stringify({ ...baseline, content_sha256: digest(JSON.stringify(baseline)) }));
    await publishWeather();
    const { content_sha256: _weatherHash, primary_model: _weatherPrimary, weather_version: _version, ...publication } = weather();
    const old = JSON.stringify({ ...publication, content_sha256: digest(JSON.stringify(publication)) });
    writeFileSync(weatherFile(), old);
    expect((await publishWeather())?.status).toBe("unchanged");
    expect(row("07", 4)).toMatchObject({ method: "chronos_mini", latest: 50 });
    expect(readFileSync(weatherFile(), "utf8")).toBe(old);
  });

  it("uses the actual supplement issuance time when evaluating lead time and error", async () => {
    await publishWeather();
    receive(day, evaluateAt, 65);
    const result = evaluateDay({ root, cameras, forecast: forecast(), now: () => Date.parse(evaluateAt) });
    if (result.status === "awaiting_measurements") throw new Error("Expected an evaluation");
    const output = JSON.parse(readFileSync(join(result.directory, "gold_forecast_evaluation.json"), "utf8"));
    expect(output).toMatchObject({ weather_sha256: weather().content_sha256, weather_issued_at_jst: weather().issued_at_jst });
    const rows = output.rows.filter((r: { location_id: string; target_at_jst: string }) =>
      r.location_id === "07" && r.target_at_jst === hourStart(day, 5));
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ model: "chronos_small", lead_minutes: 540, absolute_error: 15, in_common_set: true }),
      expect.objectContaining({ model: "chronos_weather", lead_minutes: 470, absolute_error: 5, in_common_set: true }),
      expect.objectContaining({ model: "latest", lead_minutes: 470, absolute_error: 5, in_common_set: true }),
    ]));
  });
});
