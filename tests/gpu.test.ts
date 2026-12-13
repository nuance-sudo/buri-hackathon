import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import iconv from "iconv-lite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hourStart } from "../src/contracts/constants.js";
import { annualForDay } from "../src/passages/annual-events.js";
import { issueTomorrow, readDayAhead } from "../src/passages/day-ahead.js";
import { evaluateDay } from "../src/passages/evaluate.js";
import { prepareGpu, readGpu, saveGpu } from "../src/passages/gpu.js";
import { digest, rangeTargets, saveReceipt } from "../src/passages/receipts.js";
import { cameras } from "../src/passages/runtime.js";

const { exec } = vi.hoisted(() => ({ exec: vi.fn() }));
vi.mock("node:child_process", () => ({ execFileSync: exec }));
vi.mock("../src/passages/annual-events.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/passages/annual-events.js")>(),
  annualForDay: vi.fn(),
}));

const site = "07";
const today = "2026-12-13";
const targetDay = "2026-12-14";
const clock = (time: string) => Date.parse(`${today}T${time}:00+09:00`);
const camera = cameras.find(row => row.location_id === site)!;
const hours = Array.from({ length: 24 }, (_, index) => `${index}:00`);
const source = {
  current: {
    source: "https://burikaigi.dev/", state: "BuriKaigi 2027 in 富山国際会議場",
    fetched: `${today}T18:14:00+09:00`, sha256: "e".repeat(64),
  },
  previous: { source: "https://burikaigi.dev/2026/", error: "FixtureUnavailable" },
};

function output(): Parameters<typeof saveGpu>[3] {
  return {
    model: "amazon/chronos-3-base",
    revision: "82143e8cca0640097599f53020829e66423e1f20",
    decider_revision: "4d27d8d7edcfd6616806c8684e20e2673684e283",
    gpu: "fixture",
    seconds: 4,
    predictions: Object.fromEntries(cameras.map(({ location_id }) =>
      [location_id, hours.map((_, index) => location_id === site ? index : null)])),
    decisions: { current: { setting: "indoor", format: "seated" } },
  };
}

describe("daily GPU forecast", () => {
  let root: string;
  let file: string;
  const receive = (fetched: string | number, count: number, day = "2026-12-12") => {
    const [target] = rangeTargets({ from: day, to: day }, [camera]);
    const rows = [
      ["項目", "データ名", ...hours.map(() => "")],
      ["時間", "", ...hours],
      ["人流", "通行人数", ...hours.map(() => count)],
    ];
    const csv = iconv.encode(rows.map(row => row.join(",")).join("\r\n"), "cp932");
    const receipt = saveReceipt(root, target, { status: "available", http_status: 200 },
      new Date(typeof fetched === "number" ? fetched : clock(fetched)).toISOString(), csv);
    expect(receipt.status).toBe("available");
  };
  const prepare = () => {
    const result = prepareGpu(root, targetDay);
    if (!result.meta || !result.payload) throw new Error("Expected a usable GPU request");
    return { meta: result.meta, payload: result.payload };
  };
  const issue = (options: Partial<Parameters<typeof issueTomorrow>[0]> = {}) =>
    issueTomorrow({
      root, cameras, now: () => clock("20:00"),
      predict: ({ contexts, horizon }) => ({
        metadata: { revision: "fixture-mini" },
        predictions: Object.fromEntries(Object.keys(contexts).map(id =>
          [id, Array.from({ length: horizon }, () => id === site ? 1 : null)])),
      }),
      ...options,
    });
  const publishGpu = () => saveGpu(root, targetDay, prepare().meta, output());

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(clock("18:15"));
    exec.mockReset().mockReturnValue(JSON.stringify(source));
    vi.mocked(annualForDay).mockReset();
    root = mkdtempSync(join(tmpdir(), "pulse-gpu-"));
    file = join(root, "day-ahead", targetDay, "gpu.json");
    receive("17:30", 10);
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });

  it("uses the existing CPU cutoff, publishes and reads back the GPU row set, then skips re-issuing", () => {
    issue({ now: () => clock("17:45") });
    receive("18:00", 99);
    const { meta, payload } = prepare();
    expect(meta).toMatchObject({ day: targetDay, cutoff_jst: `${today}T17:45:00.000000+09:00`, sources: source });
    expect(meta.input_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.contexts[site]).toHaveLength(672);
    expect(payload.contexts[site].at(-1)).toBe(10);
    expect(payload.contexts["14"]).toEqual(Array(672).fill(null));
    expect(payload.notices).toEqual({ current: source.current.state });
    expect(exec).toHaveBeenCalledWith("python3", ["-m", "tools.forecast.event_labels"],
      expect.objectContaining({ encoding: "utf8", timeout: 35000 }));

    const forecast = output();
    vi.setSystemTime(clock("18:20"));
    const saved = saveGpu(root, targetDay, meta, forecast);
    expect(saved).toMatchObject({ day: targetDay, available: 24, issued_at_jst: `${today}T18:20:00.000000+09:00` });
    expect(readGpu(root, targetDay)).toEqual({ ...meta, ...forecast, issued_at_jst: saved.issued_at_jst,
      content_sha256: saved.content_sha256 });
    expect(prepareGpu(root, targetDay)).toEqual({ skip: true, day: targetDay });
    expect(exec).toHaveBeenCalledTimes(1);
    const first = readFileSync(file, "utf8");
    expect(() => saveGpu(root, targetDay, meta, forecast)).toThrow("EEXIST");
    expect(readFileSync(file, "utf8")).toBe(first);
  });

  it("rejects a change to the history available at the input cutoff", () => {
    const { meta } = prepare();
    receive("18:10", 20);
    expect(() => saveGpu(root, targetDay, meta, output())).toThrow("GPU history changed");
    expect(existsSync(file)).toBe(false);
  });

  it.each([["14", 20], [site, null]] as const)("rejects inconsistent coverage at site %s", (id, value) => {
    const { meta } = prepare();
    const forecast = output();
    forecast.predictions[id][0] = value;
    expect(() => saveGpu(root, targetDay, meta, forecast)).toThrow("GPU coverage mismatch");
    expect(existsSync(file)).toBe(false);
  });

  it.each([-1, Infinity, NaN])("rejects invalid counts: %s", count => {
    const { meta } = prepare();
    const forecast = output();
    forecast.predictions[site][0] = count;
    expect(() => saveGpu(root, targetDay, meta, forecast)).toThrow("Invalid GPU counts");
    expect(existsSync(file)).toBe(false);
  });

  it("rejects future announcements, unexpected labels and mismatched sources", () => {
    const { meta } = prepare();
    const noticesAt = (fetched: string) =>
      ({ ...meta, sources: { ...source, current: { ...source.current, fetched } } });
    expect(() => saveGpu(root, targetDay, noticesAt(`${today}T18:16:00+09:00`), output()))
      .toThrow("Invalid Decider result");
    const unexpectedLabel = { ...output(), decisions: { current: { setting: "space", format: "walk_in" } } };
    expect(() => saveGpu(root, targetDay, meta, unexpectedLabel)).toThrow("Invalid Decider result");
    const missingLabel = { ...output(), decisions: {} };
    expect(() => saveGpu(root, targetDay, meta, missingLabel)).toThrow("Announcement mismatch");
    expect(existsSync(file)).toBe(false);
  });

  it("skips beyond the forecast period and prevents publication after the JST date rolls over", () => {
    expect(readGpu(root, targetDay)).toBeUndefined();
    expect(prepareGpu(root, today)).toEqual({ skip: true, day: targetDay });
    expect(exec).not.toHaveBeenCalled();
    const { meta } = prepare();
    vi.setSystemTime(new Date(`${targetDay}T00:00:00+09:00`));
    expect(() => saveGpu(root, targetDay, meta, output())).toThrow("GPU issue window closed");
    expect(existsSync(file)).toBe(false);
  });

  it("detects corrupted output before an existing publication can be reused", () => {
    const { meta } = prepare();
    saveGpu(root, targetDay, meta, output());
    const stored = JSON.parse(readFileSync(file, "utf8"));
    stored.predictions[site][3] = 100;
    writeFileSync(file, JSON.stringify(stored));
    expect(() => readGpu(root, targetDay)).toThrow("GPU digest mismatch");
    expect(() => prepareGpu(root, targetDay)).toThrow("GPU digest mismatch");
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it("selects an on-time Base forecast with the same inputs and applies the annual offsets to Base", () => {
    const saved = publishGpu();
    vi.mocked(annualForDay).mockReturnValue({
      series_id: "fixture", day_index: 1, profile_sha256: "f".repeat(64),
      offsets: { [site]: hours.map(() => 10), "14": hours.map(() => 10) },
    });
    const issueResult = issue();
    const forecast = readDayAhead(root, targetDay);
    const revision = output().revision;
    expect(issueResult).toMatchObject({ status: "published", primary_model: "chronos_base", slots: 27 * 24 * 5 });
    expect(forecast).toMatchObject({
      primary_model: "chronos_base", gpu_sha256: saved.content_sha256,
      models: { chronos_mini: "fixture-mini", chronos_base: revision, chronos_event: revision + "+annual-event-v1" },
    });
    const target = hourStart(targetDay, 5);
    const values = (id: string) => Object.fromEntries(forecast.rows.filter(row =>
      row.location_id === id && row.target_at_jst === target).map(row => [row.model, row.predicted_count]));
    expect(values(site)).toMatchObject({ chronos_mini: 1, chronos_base: 5, chronos_event: 15 });
    expect(values("14")).toMatchObject({ chronos_mini: null, chronos_base: null, chronos_event: null });
    const contents = readFileSync(issueResult.path, "utf8");
    expect(issue()).toMatchObject({ status: "unchanged", primary_model: "chronos_base" });
    expect(readFileSync(issueResult.path, "utf8")).toBe(contents);

    const evaluatedAt = Date.parse("2026-12-15T01:10:00+09:00");
    receive(evaluatedAt, 12, targetDay);
    const evaluated = evaluateDay({ root, cameras, forecast, now: () => evaluatedAt });
    if (evaluated.status === "awaiting_measurements") throw new Error("Expected the forecasts to be evaluated");
    const metrics = JSON.parse(readFileSync(join(evaluated.directory, "gold_model_metrics.json"), "utf8"));
    const evaluation = JSON.parse(readFileSync(join(evaluated.directory, "gold_forecast_evaluation.json"), "utf8"));
    expect(metrics.primary_model).toBe("chronos_base");
    expect(metrics.by_model.chronos_base.all_24.slots).toBe(27 * 24);
    expect(evaluation.rows.filter((row: { location_id: string; target_at_jst: string; model: string }) =>
      row.location_id === site && row.target_at_jst === target && row.model === "chronos_base")).toEqual([
      expect.objectContaining({ predicted_count: 5, observed_count: 12,
        lead_minutes: (Date.parse(target) - Date.parse(saved.issued_at_jst)) / 60_000 }),
    ]);
    writeFileSync(file, "{}");
    const report = vi.fn();
    expect(() => evaluateDay({ root, cameras, forecast, now: () => evaluatedAt, onGpuError: report }))
      .toThrow("GPU digest mismatch");
    expect(report).not.toHaveBeenCalled();
  });

  it("can still issue and score Base when the comparison Mini inference fails", () => {
    const onMiniError = vi.fn();
    const predict = () => { throw new Error("Mini unavailable"); };
    expect(() => issue({ predict, onMiniError })).toThrow("Mini unavailable");
    publishGpu();
    expect(issue({ predict, onMiniError })).toMatchObject({ primary_model: "chronos_base", slots: 27 * 24 * 3 });
    expect(onMiniError).toHaveBeenCalledTimes(1);
    const forecast = readDayAhead(root, targetDay);
    expect(forecast.models).not.toHaveProperty("chronos_mini");
    const result = evaluateDay({ root, cameras, forecast, now: () => Date.parse("2026-12-15T01:10:00+09:00") });
    if (!result.directory) throw new Error("Expected an evaluation");
    const metrics = JSON.parse(readFileSync(join(result.directory, "gold_model_metrics.json"), "utf8"));
    expect(metrics.by_model.chronos_base.all_24.slots).toBe(648);
    expect(metrics.by_model).not.toHaveProperty("chronos_mini");
  });

  it("uses Mini if Base was issued after the official cutoff and does not upgrade the existing issue", () => {
    publishGpu();
    const issued = issue({ now: () => clock("18:10") });
    const forecast = readDayAhead(root, targetDay);
    expect(issued).toMatchObject({ status: "published", primary_model: "chronos_mini" });
    expect(forecast.models).not.toHaveProperty("chronos_base");
    expect(forecast).not.toHaveProperty("gpu_sha256");
    expect(issue()).toMatchObject({ status: "unchanged", primary_model: "chronos_mini" });
    expect(readDayAhead(root, targetDay)).toEqual(forecast);
  });

  it("uses Mini if the inputs changed after GPU preparation", () => {
    publishGpu();
    receive("18:45", 40);
    expect(issue()).toMatchObject({ primary_model: "chronos_mini" });
    expect(readDayAhead(root, targetDay).rows.some(row => row.model === "chronos_base")).toBe(false);
  });

  it("uses Mini for a different location grid even if the input digests match", () => {
    const saved = publishGpu();
    expect(issue({ cameras: [camera] })).toMatchObject({ primary_model: "chronos_mini", slots: 24 * 3 });
    const forecast = readDayAhead(root, targetDay);
    expect(digest(JSON.stringify(forecast.inputs))).toBe(readGpu(root, targetDay)?.input_sha256);
    expect(forecast.gpu_sha256).not.toBe(saved.content_sha256);
  });

  it.each(["digest", "coverage"])("reports a broken GPU %s before using Mini via the error hook", reason => {
    const saved = publishGpu();
    const stored = readGpu(root, targetDay)!;
    const { content_sha256, ...body } = stored;
    body.predictions[site][0] = null;
    const tampered = reason === "coverage" ? digest(JSON.stringify(body)) : saved.content_sha256;
    writeFileSync(file, JSON.stringify({ ...body, content_sha256: tampered }));
    const message = reason === "coverage" ? /coverage/ : /digest mismatch/;
    expect(() => issue()).toThrow(message);
    expect(existsSync(join(root, "day-ahead", targetDay, "gold_forecast.json"))).toBe(false);
    const onGpuError = vi.fn();
    expect(issue({ onGpuError })).toMatchObject({ status: "published", primary_model: "chronos_mini" });
    expect(onGpuError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: expect.stringMatching(message) }));
  });

  it("keeps previously issued JSON without a primary model readable and byte-for-byte unchanged", () => {
    const issued = issue();
    const { content_sha256, primary_model, ...body } = readDayAhead(root, targetDay);
    const legacy = JSON.stringify({ ...body, content_sha256: digest(JSON.stringify(body)) });
    writeFileSync(issued.path, legacy);
    expect(readDayAhead(root, targetDay)).not.toHaveProperty("primary_model");
    expect(issue()).toMatchObject({ status: "unchanged", primary_model: "chronos_mini" });
    expect(readFileSync(issued.path, "utf8")).toBe(legacy);
  });
});
