import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startLocalServer } from "../src/api/local-server.js";
import { readLocalForecast } from "../src/api/local-forecast.js";
import { hourStart } from "../src/contracts/constants.js";

const day = "2026-12-14";
const issued = "2026-12-13T21:10:00.000000+09:00";
const noon = "2026-12-14T12:10:00.000000+09:00";
const hours = Array.from({ length: 24 }, (_, hour) => hour);
const sites = ["01", "02"];
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const digest = (value: unknown) => hash(JSON.stringify(value));
const seal = <T extends object>(body: T) => ({ ...body, content_sha256: digest(body) });
const grid = (first = 0) => sites.flatMap(location_id => hours.slice(first).map(hour => ({
  location_id, target_at_jst: hourStart(day, hour),
})));
const latestRows = (latest: number) => grid().map(row => ({ ...row, latest }));
let root: string;

const save = async (folder: string, name: string, value: unknown) => {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, name), JSON.stringify(value) + "\n");
};
const initial = () => ({
  schema_version: 1, day, issued_at_jst: issued, cutoff_jst: issued,
  location_ids: sites,
  models: { prior_week: "week-v1", chronos_mini: "mini-v1" },
  inputs: [],
  rows: grid().flatMap(row => [
    { ...row, model: "prior_week", model_version: "week-v1", predicted_count: 0 },
    { ...row, model: "chronos_mini", model_version: "mini-v1", predicted_count: row.location_id === "01" ? 12 : null },
  ]),
});
const baseOnly = (value: number, issuedAt = "2026-12-13T18:01:00.000000+09:00") => seal({
  model: "amazon/chronos-3-base", revision: "base-v1",
  day, issued_at_jst: issuedAt, cutoff_jst: "2026-12-13T18:00:00.000000+09:00",
  input_sha256: digest([]),
  predictions: { "01": hours.map(() => value), "02": hours.map(() => value + 1) },
});

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "toyama-local-forecast-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("local forecast", () => {
  it("serves the published Small model with its own version and no GPU artifact", async () => {
    const first = initial();
    await save(root, "gold_forecast.json", seal({
      ...first, primary_model: "chronos_small", models: { prior_week: "week-v1", chronos_small: "small-v1" },
      rows: first.rows.map(row => row.model === "chronos_mini"
        ? { ...row, model: "chronos_small", model_version: "small-v1" } : row),
    }));
    const [forecast] = (await readLocalForecast(root)).days;
    expect(forecast).toMatchObject({ primary: "chronos_small", publishedAs: "chronos_small" });
    expect(forecast.models[0]).toMatchObject({ id: "latest", version: "small-v1" });
    expect(forecast.sites[0].predictions.latest[12]).toBe(12);
  });

  it("serves the latest published forecast with the later Base comparison kept separate", async () => {
    const baseline = seal(initial());
    const weather = seal({
      day, issued_at_jst: "2026-12-13T21:12:00.000000+09:00", baseline_sha256: baseline.content_sha256,
      model_sha256: "a".repeat(64), rows: latestRows(8),
    });
    const outlook = seal({
      day, issued_at_jst: "2026-12-13T21:13:00.000000+09:00",
      baseline_sha256: baseline.content_sha256, weather_sha256: weather.content_sha256,
      snow_model_sha256: "b".repeat(64), gpu_sha256: null, rows: latestRows(15),
    });
    const base = baseOnly(20, "2026-12-13T22:10:00.000000+09:00");
    await save(root, "gold_forecast.json", baseline);
    await save(root, "gold_weather.json", weather);
    await save(root, "gold_outlook.json", outlook);
    await save(root, "gpu.json", base);

    const [forecast] = (await readLocalForecast(root)).days;
    expect(forecast.primary).toBe("chronos_mini");
    expect(forecast.models[0]).toMatchObject({ id: "latest", label: "発行版", issuedAt: outlook.issued_at_jst });
    expect(forecast.sites[0].observations).toBeNull();
    expect(forecast.sites[0].predictions.latest).toEqual(hours.map(() => 15));
    expect(forecast.sites[0].predictions.chronos_base).toEqual(hours.map(() => 20));
    expect(forecast.sites[0].predictions.prior_week).toEqual(hours.map(() => 0));
  });

  it("distinguishes joint weather forecasts even with a reused settings digest", async () => {
    const baseline = seal(initial());
    await save(root, "gold_forecast.json", baseline);
    const weather = { day, issued_at_jst: issued, baseline_sha256: baseline.content_sha256,
      model_sha256: "a".repeat(64), rows: latestRows(8) };
    await save(root, "gold_weather.json", seal(weather));
    expect((await readLocalForecast(root)).days[0].models[0].version).toBe(weather.model_sha256);
    await save(root, "gold_weather.json", seal({ ...weather, weather_version: "toyama-chronos-weather-v2" }));
    expect((await readLocalForecast(root)).days[0].models[0].version).toBe("chronos-weather-v2-" + weather.model_sha256);
  });

  it("validates adopted Base against the GPU source", async () => {
    const base = baseOnly(21);
    const body = initial();
    body.rows.push(...grid().map(row => ({ ...row, model: "chronos_base", model_version: base.revision,
      predicted_count: row.location_id === "01" ? 21 : 22 })));
    const adopted = { ...body, primary_model: "chronos_base", gpu_sha256: base.content_sha256,
      models: { ...body.models, chronos_base: base.revision } };
    await save(root, "gold_forecast.json", seal(adopted));
    await save(root, "gpu.json", base);
    const [forecast] = (await readLocalForecast(root)).days;
    expect(forecast.primary).toBe("chronos_base");
    expect(forecast.models[0].issuedAt).toBe(issued);
    expect(forecast.sites[0].predictions.latest[12]).toBe(21);

    await save(root, "gpu.json", baseOnly(22));
    await expect(readLocalForecast(root)).rejects.toThrow("Adopted Base predictions");
  });

  it("uses the latest reconciled observations and keeps the afternoon update separate", async () => {
    const directory = join(root, "day-ahead", day);
    const baseline = seal(initial());
    await save(directory, "gold_forecast.json", baseline);
    const intraday = { kind: "intraday", target_day_jst: day, issued_at_jst: noon, cutoff_jst: noon,
      rows: grid(13).map(row => ({ ...row, predicted_count: 10 })) };
    const intradayHash = digest(intraday);
    await save(join(root, "intraday", day), intradayHash + ".json", intraday);
    await save(join(root, "intraday", day), "gold_afternoon.json", seal({
      day, issued_at_jst: noon, intraday_sha256: intradayHash, model_sha256: "c".repeat(64),
      rows: grid(13).map(row => ({ ...row, chronos: 10, latest: 13 })),
    }));

    const reconcile = async (observed: number, evaluatedAt: string) => {
      const format = "day-ahead-evaluation-v1";
      const inputs = {
        format, day, issued_at_jst: issued, forecast_sha256: digest(baseline),
        observations: [
          { location: "01", status: "available", receipt: { version: observed } },
          { location: "02", status: "missing", receipt: null },
        ],
      };
      const id = digest(inputs);
      const rows = baseline.rows.map(row => {
        const available = row.location_id === "01" && row.target_at_jst === hourStart(day, 12);
        return { ...row, observed_count: available ? observed : null, quality_flag: available ? "ok" : "missing_source_file" };
      });
      const evaluation = { ...inputs, evaluation_id: id, rows };
      const path = join(directory, "evaluations", id);
      await save(path, "gold_forecast_evaluation.json", evaluation);
      await save(path, "manifest.json", {
        format, id, evaluated_at_jst: evaluatedAt, sha256: { "gold_forecast_evaluation.json": hash(JSON.stringify(evaluation) + "\n") },
      });
    };
    await reconcile(0, "2026-12-15T03:10:00.000000+09:00");
    await reconcile(8, "2026-12-15T01:10:00.000000+09:00");

    const [forecast] = (await readLocalForecast(root)).days;
    expect(forecast.sites[0].observations).toEqual(hours.map(hour => hour === 12 ? 0 : null));
    expect(forecast.sites[1].observations).toBeNull();
    expect(forecast.sites[0].predictions.latest[13]).toBe(12);
    expect(forecast.sites[0].predictions.afternoon_route).toEqual(hours.map(hour => hour >= 13 ? 13 : null));
  });

  it("accepts annual model revisions and isolates a broken optional GPU comparison", async () => {
    const baseline = initial();
    const revision = "mini-v1+annual-event-v1";
    await save(root, "gold_forecast.json", seal({
      ...baseline, models: { ...baseline.models, chronos_event: revision },
      rows: [...baseline.rows, ...grid().map(row => ({ ...row, model: "chronos_event",
        model_version: revision, predicted_count: 35 }))],
    }));
    await save(root, "gpu.json", { ...baseOnly(18), revision: "corrupt" });
    const [forecast] = (await readLocalForecast(root)).days;
    expect(forecast.publishedAs).toBe("chronos_event");
    expect(forecast.comparisonUnavailable).toBe(true);
    expect(forecast.sites[0].predictions.latest[13]).toBe(35);
    expect(forecast.sites[0].predictions.chronos_base).toBeUndefined();
  });

  it("rejects changed hashes, duplicate hours and forecasts issued on the target day", async () => {
    const baseline = initial();
    await save(root, "gold_forecast.json", { ...seal(baseline), issued_at_jst: "2026-12-13T22:10:00+09:00" });
    await expect(readLocalForecast(root)).rejects.toThrow("date or hash mismatch");
    await save(root, "gold_forecast.json", seal({ ...baseline, rows: [...baseline.rows, baseline.rows[0]] }));
    await expect(readLocalForecast(root)).rejects.toThrow("Invalid forecast grid");
    await save(root, "gold_forecast.json", seal({ ...baseline, issued_at_jst: "2026-12-14T22:10:00+09:00" }));
    await expect(readLocalForecast(root)).rejects.toThrow("date or hash mismatch");
  });

  it("handles a disabled source without using the analytics repository and hides local paths on error", async () => {
    const provider = { async getRepository() { throw new Error("Not expected for /forecast"); } };
    for (const forecastRoot of [undefined, root]) {
      const { server, origin } = await startLocalServer({ provider, sourceMode: "local-duckdb" }, { forecastRoot });
      try {
        const response = await fetch(origin + "/forecast");
        expect(response.status).toBe(forecastRoot ? 500 : 200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const payload = await response.text();
        expect(payload).not.toContain(root);
        if (forecastRoot === undefined) expect(JSON.parse(payload)).toEqual({ days: [] });
        expect((await fetch(origin + "/forecast?source=any")).status).toBe(400);
        expect((await fetch(origin + "/forecast", { method: "POST" })).status).toBe(405);
      } finally {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
    }
  });
});

it("keeps the published Mini outlook without recalculating Base in legacy preview directories", async () => {
  const gpu = baseOnly(20);
  const baseline = seal({ ...initial(), cutoff_jst: gpu.cutoff_jst, rows: initial().rows.map(row =>
    ({ ...row, predicted_count: row.model === "chronos_mini" ? 12 : row.predicted_count })) });
  const model = { version: "toyama-rain-combined-v1", first: day, last: day, factors: { "01": { "3": 1.25 } } };
  const rain = hours.map(h => h === 12 ? 2 : h === 13 ? null : 0);
  const weather = seal({
    day, issued_at_jst: issued, baseline_sha256: baseline.content_sha256, rain,
    model_sha256: hash(JSON.stringify(model) + "\n"),
    rows: grid().map(row => ({ ...row, latest: 16, chronos_weather: 16 })),
  });
  const outlook = seal({
    day, issued_at_jst: issued, baseline_sha256: baseline.content_sha256, weather_sha256: weather.content_sha256,
    snow_model_sha256: "a".repeat(64), event_decision: { decision: "no_event" },
    rows: grid().map(row => ({ ...row, latest: 8, factor: .5 })),
  });
  await save(root, "gold_forecast.json", baseline);
  await save(root, "gold_weather.json", weather);
  await save(root, "gold_outlook.json", outlook);
  await save(root, "gpu.json", gpu);
  await save(root, "rain-model.json", model);
  const [forecast] = (await readLocalForecast(root)).days;
  expect(forecast.primary).toBe("chronos_mini");
  expect(forecast.sites[0].predictions.latest[12]).toBe(8);
  expect(forecast.sites[0].predictions.base_replay).toBeUndefined();
  expect(forecast.sites[0].predictions.chronos_base[12]).toBe(20);
});
