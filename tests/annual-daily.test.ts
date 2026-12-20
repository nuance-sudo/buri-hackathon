import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import iconv from "iconv-lite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hourStart } from "../src/contracts/constants.js";
import { annualForDay } from "../src/passages/annual-events.js";
import { issueTomorrow, readDayAhead } from "../src/passages/day-ahead.js";
import { comparisonInput } from "../src/passages/event-comparison.js";
import { evaluateDay } from "../src/passages/evaluate.js";
import { rangeTargets, saveReceipt } from "../src/passages/receipts.js";
import type { Predict } from "../src/passages/update-today.js";

vi.mock("../src/passages/annual-events.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/passages/annual-events.js")>(),
  annualForDay: vi.fn(),
}));

const cameras = ["07", "08", "19"].map(location_id => ({ location_id, supports_attributes: false }));
const day = "2026-05-31";
const issueAt = "2026-05-30T21:00:00+09:00";
const evaluateAt = "2026-06-01T02:00:00+09:00";
const hours = Array.from({ length: 24 }, (_, hour) => hour);
const passing = (value: number) => iconv.encode([
  ["項目", "データ名", ...hours.map(() => "")],
  ["時間", "", ...hours.map(hour => hour + ":00")],
  ["人流", "通行人数", ...hours.map(() => value)],
].map(row => row.join(",")).join("\r\n"), "cp932");

const event = {
  series_id: "sanno",
  day_index: 1,
  profile_sha256: "a".repeat(64),
  offsets: {
    "07": hours.map(hour => hour === 5 ? 15 : hour === 6 ? -60 : 0),
    "19": hours.map(() => 15),
  },
};
const predict: Predict = ({ contexts, horizon }) => ({
  metadata: { model: "amazon/chronos-3-small", revision: "test-rev" },
  predictions: Object.fromEntries(Object.entries(contexts).map(([id, context]) => [
    id, Array.from({ length: horizon }, () => context.some(value => value !== null) ? 40 : null),
  ])),
});

describe("annual event day-ahead publication and evaluation", () => {
  let root: string;
  const loadEvent = vi.mocked(annualForDay);
  const run = (annualRoot?: string) => issueTomorrow({ root, cameras, predict, annualRoot, now: () => Date.parse(issueAt) });
  const archive = () => readDayAhead(root, day);
  const save = (date: string, fetched: string, count: number) => {
    for (const target of rangeTargets({ from: date, to: date }, cameras.slice(0, 2))) {
      saveReceipt(root, target, { status: "available", http_status: 200 }, fetched, passing(count));
    }
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pulse-annual-daily-"));
    loadEvent.mockReset();
    save("2026-05-24", "2026-05-25T02:00:00+09:00", 35);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("publishes an additional model with provenance and does not change an already-issued forecast", () => {
    loadEvent.mockReturnValue(event);
    const annualRoot = join(root, "historical");
    const issued = run(annualRoot);
    expect(issued).toMatchObject({ status: "published", slots: 3 * 24 * 4 });
    expect(loadEvent).toHaveBeenCalledWith(annualRoot, day, "2026-05-30T21:00:00.000000+09:00");
    const forecast = archive();
    const row = (location: string, hour: number, model = "chronos_event") =>
      forecast.rows.find(item => item.location_id === location &&
        item.target_at_jst === hourStart(day, hour) && item.model === model);
    expect(forecast.annual_event).toEqual(event);
    expect(row("07", 5)).toMatchObject({ predicted_count: 55, model_version: "test-rev+annual-event-v1" });
    expect(row("07", 5, "chronos_small")?.predicted_count).toBe(40);
    expect(row("07", 6)?.predicted_count).toBe(0);
    expect(row("07", 1)?.predicted_count).toBe(40);
    expect(row("08", 5)?.predicted_count).toBe(40);
    expect(row("19", 5)?.predicted_count).toBeNull();

    const saved = readFileSync(issued.path, "utf8");
    loadEvent.mockReturnValue(undefined);
    expect(run()).toMatchObject({ status: "unchanged" });
    expect(loadEvent).toHaveBeenCalledTimes(1);
    expect(readFileSync(issued.path, "utf8")).toBe(saved);
  });

  it("replays the original contexts and marks only sites with annual offsets", () => {
    loadEvent.mockReturnValue(event);
    run();
    const input = comparisonInput(root, day);
    expect(input.annual_sites).toEqual(["07", "19"]);
    expect(input.base["07"][5]).toBe(40);
    expect(input.contexts["07"]).toHaveLength(672);
    expect(input.contexts["07"]).toContain(35);
    save("2026-05-24", "2026-05-31T01:00:00+09:00", 100);
    expect(comparisonInput(root, day)).toEqual(input);
    save("2026-05-23", "2026-05-30T20:00:00+09:00", 60);
    expect(() => comparisonInput(root, day)).toThrow("Cannot reproduce");
  });

  it("evaluates both Chronos variants on the common set", () => {
    loadEvent.mockReturnValue({ ...event, offsets: { "07": hours.map(() => 15) } });
    run();
    save(day, evaluateAt, 55);
    const forecast = archive();
    const evaluated = evaluateDay({ root, cameras, forecast, now: () => Date.parse(evaluateAt) });
    expect(evaluated.status).toBe("evaluated");
    if (evaluated.status === "awaiting_measurements") throw new Error("Expected an evaluation");
    const { by_model } = JSON.parse(readFileSync(join(evaluated.directory, "gold_model_metrics.json"), "utf8"));
    expect(by_model.chronos_event.common_core_05_23).toMatchObject({ slots: 38, matched: 38, mae: 7.5 });
    expect(by_model.chronos_small.common_core_05_23).toMatchObject({ slots: 38, matched: 38, mae: 15 });
    expect(by_model.chronos_event.by_location["07"].core_05_23).toMatchObject({ matched: 19, mae: 0 });
    expect(() => evaluateDay({ root, cameras, forecast: { ...forecast, annual_event: undefined },
      now: () => Date.parse(evaluateAt) })).toThrow("annual event metadata");
  });

  it("keeps the three-model format on ordinary days and includes the event in the input hash", () => {
    const ordinary = run();
    const forecast = archive();
    expect(ordinary.slots).toBe(3 * 24 * 3);
    expect(Object.keys(forecast.models)).toEqual(["prior_week", "same_weekday_mean", "chronos_small"]);
    expect(forecast).not.toHaveProperty("annual_event");
    rmSync(ordinary.path);
    loadEvent.mockReturnValue(event);
    run();
    expect(archive().input_id).not.toBe(forecast.input_id);
  });
});
