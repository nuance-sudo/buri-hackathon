import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import iconv from "iconv-lite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hourStart } from "../src/contracts/constants.js";
import type { DayAhead } from "../src/passages/day-ahead.js";
import { evaluateDay } from "../src/passages/evaluate.js";
import { rangeTargets, saveReceipt } from "../src/passages/receipts.js";

const day = "2026-12-13";
const release = "2026-12-14";
const cameras = ["07", "19"].map(location_id => ({ location_id, supports_attributes: false }));
const targets = rangeTargets({ from: day, to: day }, cameras);
const hours = Array.from({ length: 24 }, (_, hour) => hour);
const models = ["prior_week", "same_weekday_mean", "chronos_mini"];
const fixture = (): DayAhead => ({
  day, issued_at_jst: "2026-12-12T21:00:00.000000+09:00", cutoff_jst: "2026-12-12T20:59:00.000000+09:00",
  input_id: "a".repeat(64),
  rows: cameras.flatMap(camera => hours.flatMap(hour => models.map((model, index) => ({
    location_id: camera.location_id, target_at_jst: hourStart(day, hour), model,
    model_version: `${model}-v1`,
    predicted_count: model === "chronos_mini" && hour === 6 ? null : (index + 1) * 10,
  })))),
} as DayAhead);

const csv = (counts: Array<string | number>) => iconv.encode([
  ["項目", "データ名", ...hours.map(() => "")],
  ["時間", "", ...hours.map(hour => hour + ":00")],
  ["人流", "通行人数", ...counts],
].map(row => row.join(",")).join("\r\n"), "cp932");

describe("day-ahead evaluation", () => {
  let root: string;
  const read = (directory: string, name: string) => readFileSync(join(directory, name + ".json"), "utf8");
  const archive = () => join(root, "day-ahead", day, "evaluations");
  const evaluate = (hm: string, forecast = fixture()) => evaluateDay({
    root, cameras, forecast, now: () => Date.parse(`${release}T${hm}:00+09:00`),
  });
  const published = (hm: string, forecast = fixture()) => {
    const result = evaluate(hm, forecast);
    if (result.status === "awaiting_measurements") throw new Error("Expected an evaluation");
    return result;
  };
  const receive = (target: number, hm: string, counts?: Array<string | number>) =>
    saveReceipt(root, targets[target], counts
      ? { status: "available", http_status: 200 }
      : { status: "not_found", http_status: 404 },
      `${release}T${hm}:00+09:00`, counts ? csv(counts) : undefined);
  beforeEach(() => root = mkdtempSync(join(tmpdir(), "pulse-evaluate-")));
  afterEach(() => rmSync(root, { force: true, recursive: true }));

  it("records missing data at release and ignores receipts acquired after the evaluation time", () => {
    receive(0, "02:00", hours.map(() => 5));
    expect(evaluate("00:59")).toEqual({ status: "awaiting_measurements", day });
    expect(existsSync(archive())).toBe(false);
    const missing = published("01:00");
    expect(missing).toMatchObject({ status: "evaluated", available_camera_days: 0 });
    const { by_model } = JSON.parse(read(missing.directory, "gold_model_metrics"));
    expect(by_model.prior_week.all_24).toMatchObject({
      slots: 48, predicted: 48, observed: 0, matched: 0, matched_coverage: 0, mae: null, wape: null,
      lead_minutes: { min: 180, mean: 870, max: 1560 },
    });
    expect(published("01:15")).toMatchObject({ status: "unchanged", id: missing.id });
    const arrival = published("02:00");
    expect(arrival).toMatchObject({ status: "evaluated", available_camera_days: 1 });
    expect(arrival.id).not.toBe(missing.id);
  });

  it("distinguishes a valid zero and missing counts and compares the same slots for all models", () => {
    receive(0, "01:00", hours.map(hour => hour === 8 ? "" : hour === 5 ? 0 : 10));
    receive(1, "01:02", hours.map(() => 0));
    const { directory } = published("01:03");
    const { by_model } = JSON.parse(read(directory, "gold_model_metrics"));
    expect(by_model.prior_week.core_05_23).toMatchObject({
      slots: 38, observed: 18, matched: 18, mae: 10 / 18, wape: 10 / 170,
    });
    expect(by_model.chronos_mini.core_05_23).toMatchObject({ matched: 17, observed: 18, predicted: 36 });
    expect(by_model.prior_week.common_core_05_23).toMatchObject({ slots: 17, matched: 17, mae: 10 / 17 });
    expect(by_model.prior_week.by_location["19"].core_05_23).toMatchObject({ slots: 19, matched: 0, mae: null });
    const { rows } = JSON.parse(read(directory, "gold_forecast_evaluation"));
    const zero = rows.find((row: { location_id: string; target_at_jst: string; model: string }) =>
      row.location_id === "07" && row.target_at_jst === hourStart(day, 5) && row.model === "prior_week");
    expect(zero).toMatchObject({ quality_flag: "ok", observed_count: 0, absolute_error: 10, in_common_set: true });
    expect(rows.find((row: { location_id: string }) => row.location_id === "19")).toMatchObject({
      quality_flag: "all_zero_unannotated", observed_count: null, absolute_error: null,
    });
  });

  it("preserves versions on delayed arrival and correction and detects corrupted output", () => {
    receive(0, "01:00");
    receive(0, "01:15");
    const first = published("01:00");
    expect(published("01:15")).toMatchObject({ status: "unchanged", id: first.id });
    receive(0, "02:00", hours.map(() => 12));
    const arrived = published("02:00");
    const original = read(arrived.directory, "gold_forecast_evaluation");
    expect(JSON.parse(original).observations[0]).toMatchObject({ arrivals_after_404: 1, corrections: 0 });
    receive(0, "04:00", hours.map(() => 20));
    const corrected = published("05:00");
    expect(JSON.parse(read(corrected.directory, "gold_forecast_evaluation")).observations[0]).toMatchObject({
      arrivals_after_404: 1, corrections: 1,
    });
    expect(new Set([first.id, arrived.id, corrected.id]).size).toBe(3);
    expect(read(arrived.directory, "gold_forecast_evaluation")).toBe(original);
    expect(readdirSync(archive())).toHaveLength(3);
    writeFileSync(join(corrected.directory, "gold_model_metrics.json"), "{}");
    expect(() => evaluate("05:00")).toThrow("Stored evaluation differs");
  });

  it("rejects malformed predictions and issues outside the previous JST day", () => {
    const forecast = fixture();
    expect(() => evaluate("01:00", { ...forecast, issued_at_jst: hourStart(day, 1) })).toThrow("previous JST day");
    const rows = forecast.rows.map((row, index) => index ? row : { ...row, predicted_count: -1 });
    expect(() => evaluate("01:00", { ...forecast, rows })).toThrow("Invalid prediction");
    const duplicate = [...forecast.rows.slice(1), forecast.rows[1]];
    expect(() => evaluate("01:00", { ...forecast, rows: duplicate })).toThrow("one prediction per");
    expect(existsSync(archive())).toBe(false);
  });

  it("reports WAPE as undefined when matched valid observations sum to zero", () => {
    receive(0, "01:00", hours.map(hour => hour === 5 ? 10 : 0));
    const forecast = fixture();
    const rows = forecast.rows.map(row => row.target_at_jst === hourStart(day, 5)
      ? { ...row, predicted_count: null } : row);
    const { directory } = published("01:10", { ...forecast, rows });
    expect(JSON.parse(read(directory, "gold_model_metrics")).by_model.prior_week.core_05_23).toMatchObject({
      observed: 19, matched: 18, actual_sum: 0, mae: 10, wape: null,
    });
  });
});
