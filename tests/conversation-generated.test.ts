import { expect, it } from "vitest";
// @ts-expect-error Native Node scenario templates.
import { dataset, generate, siteNames } from "../tools/conversation-scenarios/generated.mjs";
// @ts-expect-error Browser-independent evidence checks.
import { assess, fixedScore, hasReadings, matches } from "../tools/conversation-scenarios/score.mjs";

it("recreates the same tasks and answers without depending on the actor or browser", () => {
  const snapshot = (seed: number) => JSON.stringify(generate(seed));
  expect(snapshot(153)).toBe(snapshot(153));
  expect(snapshot(153)).not.toBe(snapshot(154));
  const { fixed, free } = generate(153);
  expect(new Set(fixed.map((s: { purpose: string }) => s.purpose)).size).toBe(10);
  expect(new Set(free.map((s: { purpose: string }) => s.purpose)).size).toBe(8);
  expect(new Set(free.map((s: { expectations: { state: { places: string[] } }[] }) =>
    s.expectations[0].state.places[0])).size).toBe(Object.keys(siteNames).length);
});

it("calculates sums, peaks, projections and rounded estimates independently from the fixture rows", () => {
  for (const seed of [0, 1, 42, 153, 2027, 0xffffffff]) {
    const { free } = generate(seed);
    for (const scenario of free) {
      for (const { state, readings, answer, peak } of scenario.expectations) {
        for (const r of readings) {
          const cell = (hour: number) => {
            const raw = scenario.adjustCount({ locationId: r.place, observedDateJst: state.date, hourJst: hour });
            return state.forecast ? scenario.forecastValue(state.date, r.place, hour) :
              state.age == null ? raw.passingCount : raw["age" + state.age * 10 + "Count"];
          };
          if (state.metric === "sum") {
            let total = 0;
            for (let h = state.from; h <= state.to; h++) total += cell(h);
            expect(r.value).toBe(total);
          } else expect(r.value).toBe(cell(state.hour));
          if (peak) {
            const [, start, end] = scenario.goals[0].match(/(\d+)〜(\d+)時台/);
            for (let h = Number(start); h <= Number(end); h++) expect(r.value).toBeGreaterThanOrEqual(cell(h));
          }
          if (answer) {
            const percent = Number(scenario.goals[0].match(/(\d+)%/)[1]);
            expect(answer).toEqual([{ unit: "枚", value: Math.ceil(r.value * percent / 100) }]);
          }
        }
      }
    }
  }
});

it("distinguishes dates even on age-filtered readings and keeps the legacy data intact", () => {
  const world = dataset(153);
  const read = (date: string) => world.readings({ date, age: 3, places: ["09"], hour: 13 })[0].value;
  expect(read("2026-06-06")).not.toBe(read("2026-06-13"));
  const original = { observedDateJst: "2026-06-06", hourJst: 13, locationId: "09", age30Count: 12 };
  expect(world.adjustCount(original).age30Count).toBe(read("2026-06-06"));
  expect(original.age30Count).toBe(12);
});

it("does not reward swapped amounts, wrong units or another question that happens to contain the answer", () => {
  const readings = [{ label: "地点A", place: "01", value: 24 }, { label: "地点B", place: "02", value: 36 }];
  expect(hasReadings("地点B 36 件、地点A 24件", readings)).toBe(true);
  expect(hasReadings("地点A 36件、地点B 24件", readings)).toBe(false);
  for (const text of ["124件", "24人", "24件/時", "2.24件", "-24件", "−24件"])
    expect(hasReadings(text, [readings[0]])).toBe(false);
  const state = { date: "2026-06-11", hour: 16, metric: "hour", age: null, places: ["01"] };
  const after = { text: "比較\n2026-06-11 実測 ・ 17時台と16時台 ・ 全年代\n24件",
    map: { date: state.date, hour: 16, pins: [["01", "A", "地点A 24"]] } };
  expect(assess({ state, readings: [readings[0]] }, after, "24件")).toMatchObject({
    display: false, conditions: true, decision: true,
  });
  expect(matches({ ...state, forecast: true }, state)).toBe(false);
  const single = { state, readings: [readings[0]] };
  expect(assess(single, after, "24件", true)).toMatchObject({ display: true, mapOnly: true });
  expect(assess({ ...single, state: { ...state, metric: "sum" } }, after, "24件", true).display).toBe(false);
  for (const text of ["24件ではなく36件", "24件ではない", "マルート前の24件", "地点Aは24件または36件"])
    expect(assess(single, after, text).decision).toBe(false);
  expect(assess({ state, readings }, after, "地点A 24件、地点B 36件、地点A 36件").decision).toBe(false);
  expect(assess({ ...single, peak: true }, after, "16時は24件だが18時台が最多").decision).toBe(false);
  expect(assess({ ...single, peak: true }, after, "15〜17時台の最多の1時間は16時台、地点Aは24件").decision).toBe(true);
});

it("accepts an explicit data limitation and rejects a generic clarification", () => {
  const expected = generate(153).fixed.find((row: { purpose: string }) => row.purpose === "limits").steps[1];
  const screen = { meta: "確認", text: "通過数から売上や来店人数は求められません",
    map: { date: expected.state.date, hour: expected.state.hour, pins: [] } };
  expect(fixedScore(expected, screen, screen, []).intent).toBe(true);
  expect(fixedScore(expected, screen, { ...screen, text: "何を知りたいですか？" }, []).intent).toBe(false);
});
