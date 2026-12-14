import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import iconv from "iconv-lite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueTomorrow, readDayAhead } from "../src/passages/day-ahead.js";
import { rangeTargets, saveReceipt } from "../src/passages/receipts.js";
import type { Predict } from "../src/passages/update-today.js";

const cameras = [{ location_id: "07", supports_attributes: false }, { location_id: "19", supports_attributes: false }];
const today = "2026-12-13";
const tomorrow = "2026-12-14";
const time = (hm: string) => Date.parse(`${today}T${hm}:00+09:00`);
const hours = Array.from({ length: 24 }, (_, hour) => hour + ":00");
const csv = (value: number, withZero = false) => iconv.encode([
  ["項目", "データ名", ...hours.map(() => "")],
  ["時間", "", ...hours],
  ["人流", "通行人数", ...hours.map((_, hour) => withZero && hour === 5 ? 0 : value)],
].map(row => row.join(",")).join("\r\n"), "cp932");

const synthetic: Predict = ({ contexts, horizon }) => ({
  metadata: { model: "amazon/chronos-3-small", revision: "test-rev" },
  predictions: Object.fromEntries(Object.entries(contexts).map(([id, history]) => [
    id, Array.from({ length: horizon }, (_, offset) => history.some(value => value !== null) ? offset : null),
  ])),
});

describe("day-ahead publication", () => {
  let root: string;
  let clock: number;
  let file: string;
  const predict = vi.fn(synthetic);
  const run = (prediction = predict as Predict) => issueTomorrow({ root, cameras, predict: prediction, now: () => clock });
  const save = (observed: string, fetched: number, value: number, withZero = false) => {
    const [target] = rangeTargets({ from: observed, to: observed }, cameras);
    return saveReceipt(root, target, { status: "available", http_status: 200 },
      new Date(fetched).toISOString(), csv(value, withZero));
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pulse-day-ahead-"));
    file = join(root, "day-ahead", tomorrow, "gold_forecast.json");
    clock = time("20:00");
    predict.mockClear();
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("uses only eligible receipts, retains gaps and measured zeros, and forecasts the full next day", () => {
    save("2026-11-14", time("10:00"), 90); // Too old for the 28-day context.
    save("2026-11-16", time("10:00"), 16); // Target minus four weeks.
    save("2026-11-23", time("10:00"), 0); // An unannotated all-zero day is unusable.
    save("2026-11-30", time("10:00"), 14);
    save("2026-12-07", time("10:00"), 7, true);
    const receipt = save("2026-12-12", time("10:00"), 12);
    save("2026-12-12", time("19:00"), 13);
    save("2026-12-12", time("21:00"), 99); // Later correction.
    save("2026-12-13", time("10:00"), 99); // Not eligible for the day-ahead input.
    expect(run()).toMatchObject({ status: "published", day: tomorrow, slots: 144, available: 72 });
    const artifact = readDayAhead(root, tomorrow);
    expect(artifact.issued_at_jst).toBe(today + "T20:00:00.000000+09:00");
    expect(artifact.cutoff_jst).toBe(artifact.issued_at_jst);
    expect(artifact.inputs.find(input => input.date === "2026-12-12")).toMatchObject({
      fetched_at_jst: today + "T19:00:00.000000+09:00",
      sha256: expect.not.stringMatching(receipt.content_sha256!),
    });
    expect(artifact.inputs.map(input => input.date)).toEqual([
      "2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07", "2026-12-12",
    ]);
    expect(artifact.content_sha256).toMatch(/^[0-9a-f]{64}$/);
    const [{ contexts, horizon }] = predict.mock.calls[0];
    expect(horizon).toBe(48);
    expect(contexts["07"]).toHaveLength(672);
    expect(contexts["07"][0]).toBeNull();
    expect(contexts["07"][24]).toBe(16);
    expect(contexts["07"][8 * 24]).toBeNull();
    expect(contexts["07"].at(-1)).toBe(13);
    expect(contexts["19"].every(value => value === null)).toBe(true);

    const hour5 = artifact.rows.filter(row => row.location_id === "07" && row.target_at_jst.endsWith("05:00:00+09:00"));
    expect(hour5.map(row => [row.model, row.predicted_count])).toEqual([
      ["prior_week", 0], ["same_weekday_mean", 10], ["chronos_small", 29],
    ]);
    expect(hour5[2].model_version).toBe("test-rev");
    expect(new Set(artifact.rows.map(row => row.target_at_jst)).size).toBe(24);
    expect(artifact.rows.at(-1)?.target_at_jst).toBe(tomorrow + "T23:00:00+09:00");
  });

  it("keeps the original issue byte-for-byte and checks its integrity before skipping inference", () => {
    save("2026-12-12", time("13:00"), 10);
    run();
    const first = readFileSync(file, "utf8");
    clock = time("21:00");
    save("2026-12-12", time("20:30"), 20);
    expect(run()).toMatchObject({ status: "unchanged", issued_at_jst: today + "T20:00:00.000000+09:00" });
    expect(predict).toHaveBeenCalledTimes(1);
    expect(readFileSync(file, "utf8")).toBe(first);
    const changed = JSON.parse(first);
    changed.rows[2].predicted_count = 999;
    writeFileSync(file, JSON.stringify(changed));
    expect(() => run()).toThrow("content hash mismatch");
    expect(predict).toHaveBeenCalledTimes(1);
  });

  it("rejects no usable input without invoking the model", () => {
    save("2026-12-12", time("10:00"), 0);
    save("2026-12-12", time("21:00"), 4);
    expect(() => run()).toThrow("No usable measurements");
    expect(predict).not.toHaveBeenCalled();
    expect(existsSync(file)).toBe(false);
  });

  it("rejects a different model before publishing a Small forecast", () => {
    save("2026-12-12", time("10:00"), 10);
    expect(() => run(input => ({
      ...synthetic(input), metadata: { model: "amazon/chronos-3-mini", revision: "mini" },
    }))).toThrow("Expected Chronos-3 Small");
    expect(existsSync(file)).toBe(false);
  });

  it("rejects malformed model forecasts or midnight crossing without leaving an issue", () => {
    save("2026-12-12", time("10:00"), 10);
    expect(() => run(input => {
      const response = synthetic(input);
      response.predictions["07"][25] = NaN;
      return response;
    })).toThrow("Invalid forecast values");
    expect(() => run(input => {
      clock = Date.parse(tomorrow + "T00:00:00+09:00");
      return synthetic(input);
    })).toThrow("crossed midnight");
    expect(existsSync(file)).toBe(false);
  });

  it("discards the prepared file if writing reaches the next JST day", () => {
    save("2026-12-12", time("10:00"), 10);
    const now = vi.fn().mockReturnValueOnce(time("23:59")).mockReturnValueOnce(time("23:59"))
      .mockReturnValue(Date.parse(tomorrow + "T00:00:00+09:00"));
    expect(() => issueTomorrow({ root, cameras, predict, now })).toThrow("Publication crossed midnight");
    expect(readdirSync(join(root, "day-ahead", tomorrow))).toEqual([]);
  });

  it("rejects a backwards clock during inference and on repeat publication", () => {
    save("2026-12-12", time("10:00"), 10);
    expect(() => run(input => {
      clock = time("19:59");
      return synthetic(input);
    })).toThrow("Clock moved backwards");
    expect(existsSync(file)).toBe(false);
    clock = time("20:00");
    run();
    clock = time("19:59");
    expect(() => run()).toThrow("Clock precedes forecast issue");
  });

  it("keeps the first issue when overlapping publishers reach the final link", () => {
    save("2026-12-12", time("10:00"), 10);
    let first: string;
    const second = run(input => {
      expect(run()).toMatchObject({ status: "published" });
      first = readFileSync(file, "utf8");
      const response = synthetic(input);
      response.metadata.revision = "overlapping";
      return response;
    });
    expect(second.status).toBe("unchanged");
    expect(readFileSync(file, "utf8")).toBe(first!);
    expect(readdirSync(join(root, "day-ahead", tomorrow))).toEqual(["gold_forecast.json"]);
  });
});
