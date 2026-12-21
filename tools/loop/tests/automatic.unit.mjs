import { expect, test, vi } from "vitest";
import { createConversation } from "../../../apps/web/src/conversation/conversation.js";
import { automaticOptions, applyAutomatic } from "../../../apps/web/src/conversation/automatic.ts";

const date = "2026-06-13";
const prior = "2026-06-06";
const sites = ["09", "17"].map((locationId, i) => ({
  locationId, displayName: "Synthetic " + locationId, areaId: String(i + 1),
}));
const days = new Map([date, prior].map(day => [day, { hasAttributes: true, observe: () => 10 }]));
const data = {
  sites, calendar: { today: date, latest: date, observed: new Set(days.keys()), predicted: new Set() },
  ensure: async () => {}, days,
};
const engine = createConversation(data, sites, []);
const signal = new AbortController().signal;
const base = { date, forecast: false, view: "chart", places: [sites[0]], age: 3,
  metric: "hour", hour: 13, from: 5, to: 23, area: null, all: false };
const ask = (text, state = base) => engine.route(text, state, signal);
const apply = async (text, action, state = base) =>
  applyAutomatic(await ask(text, state), action, state, signal, engine);

test("a missing ending hour is selected using the existing validated choice handler", async () => {
  const req = await ask("12時から合計で");
  expect(automaticOptions(req)).toEqual({ hint: "end",
    options: [...Array.from({ length: 12 }, (_, i) => "h" + (12 + i)), "unavailable"] });
  const next = await apply("12時から合計で", "h14");
  expect(next.issue).toBeFalsy();
  expect(next.task).toMatchObject({ places: base.places, age: 3, date, from: 12, to: 14, metric: "sum" });
  expect(next.assumption).toBe("終了時刻を14時台としました。");
  await expect(apply("12時から合計で", "h11")).rejects.toThrow();
});

test.each([
  ["朝", "morning", 6, 9],
  ["午前中", "am", 5, 11],
  ["昼", "noon", 11, 13],
  ["午後", "afternoon", 12, 17],
  ["夕方", "evening", 16, 18],
  ["夜", "night", 19, 22],
])("a vague period %s can use a local time window", async (phrase, action, from, to) => {
  const q = phrase + "の通過数";
  expect(automaticOptions(await ask(q))).toEqual({ hint: "time", options: [action, "unavailable"] });
  const next = await apply(q, action);
  expect(next.issue).toBeFalsy();
  expect(next.task).toMatchObject({ places: base.places, date, age: 3, from, to, metric: "sum" });
  expect(next.assumption).toContain(from + "〜" + to);
});

test("approximate single hours use the local hourly slot without changing date", async () => {
  const q = "先週の午後2時頃の通過数";
  const req = await ask(q);
  expect(automaticOptions(req)).toEqual({ hint: "time", options: ["h14", "unavailable"] });
  const next = await apply(q, "h14");
  expect(next.issue).toBeFalsy();
  expect(next.task).toMatchObject({ date: prior, hour: 14, places: base.places, age: 3 });
});

test("an unspecified comparison can locally compare the previous week", async () => {
  const req = await ask("比較");
  expect(automaticOptions(req)).toEqual({ hint: "compare", options: ["week", "unavailable"] });
  const next = await apply("比較", "week");
  expect(next.issue).toBeFalsy();
  expect(next.task).toMatchObject({ date, places: base.places, view: "event", hour: base.hour });
});

test("an unknown request offers only readings possible for the selected sites", async () => {
  const one = await ask("お願いします");
  expect(automaticOptions(one)).toEqual({ hint: "unknown", options: ["selected", "series", "unavailable"] });
  const pair = { ...base, places: sites };
  expect(automaticOptions(await ask("お願いします", pair)).options).toContain("compare");
  const next = await apply("お願いします", "compare", pair);
  expect(next.issue).toBeFalsy();
  expect(next.task).toMatchObject({ places: sites, view: "compare" });
  expect(automaticOptions(await ask("ありがとう"))).toBeUndefined();
});

test.each([
  "12月31日の夕方",
  "明日の予測の夜",
  "25時頃",
  "14時99分",
  "14:059",
  "6月13日月曜日の夕方",
  "夕方の14時頃",
  "夕方の101%で試算",
  "23時から12時まで",
  "101%で試算",
  "移動人数",
  "店舗の営業時間",
  "9時と10時と11時",
  "朝と夜",
  "夕方以降の人流",
  "昼までの通過数",
])("does not offer an assumption for an unsupported or contradictory condition %s", async q => {
  expect(automaticOptions(await ask(q))).toBeUndefined();
});

test("unavailable preserves the committed selection without a second engine call", async () => {
  const req = await ask("夕方");
  const mocked = { route: vi.fn(), resolveChoiceRequest: vi.fn() };
  const next = await applyAutomatic(req, "unavailable", base, signal, mocked);
  expect(next).toMatchObject({ task: base, issue: "unavailable", mode: "agent" });
  expect(mocked.route).not.toHaveBeenCalled();
  expect(mocked.resolveChoiceRequest).not.toHaveBeenCalled();
  await expect(applyAutomatic(req, "night", base, signal, mocked)).rejects.toThrow();
});

test("an inherited area's summary cannot become a camera trend", async () => {
  const area = { ...base, areaIds: ["1"], view: "compare", all: true };
  const unavailable = await apply("お願いします", "series", area);
  expect(unavailable).toMatchObject({ task: area, issue: "unavailable" });
  const next = await apply("夕方の通過数", "evening", area);
  expect(next.issue).toBeFalsy();
  expect(next.task).toMatchObject({ areaIds: ["1"], from: 16, to: 18 });
});

const compareHistory = (state, log) => createConversation(data, sites, log).route("比較", state, signal);
const entry = (patch = {}, extra = {}) => ({ result: { ...base, ...patch }, ...extra });

test("a bare comparison searches all completed answers for the most recent compatible reading", async () => {
  const history = [
    entry({ hour: 8 }),
    entry({ hour: 11 }),
    entry({ hour: 9, age: 2 }),
    entry({ hour: 12, date: prior }),
    entry({ hour: 10 }, { issue: "missing" }),
    entry({ hour: 7 }, { manual: true }),
    entry({ hour: 15 }, { comparison: { kind: "hours", dates: [date], slots: [14, 15] } }),
    entry({ hour: 16, view: "weather" }),
    entry(),
  ];
  const next = await compareHistory(base, history);
  expect(next.comparison).toEqual({ kind: "hours", dates: [date], slots: [11, 13] });
  expect(next.task).toMatchObject({ places: base.places, hour: 13, age: 3 });
});

test("a compatible date reading may precede newer observations that differ on two axes", async () => {
  const next = await compareHistory(base, [
    entry({ date: prior }), entry({ hour: 10, date: prior }), entry(),
  ]);
  expect(next.comparison).toEqual({ kind: "dates", dates: [prior, date] });
  expect(next.task).toMatchObject({ date, hour: 13, places: base.places });
});

test("a manual change uses the current location and skips stale selections", async () => {
  const state = { ...base, places: [sites[1]], hour: 14 };
  const history = [
    entry({ places: [sites[1]], hour: 8 }),
    entry({ hour: 11 }),
    entry({ hour: 12 }),
    { result: state, manual: true },
  ];
  const next = await compareHistory(state, history);
  expect(next.comparison).toEqual({ kind: "hours", dates: [date], slots: [8, 14] });
  expect(next.task).toMatchObject({ places: state.places, hour: 14 });
  const noMatch = await compareHistory(state, history.slice(1));
  expect(noMatch.issue).toBe("clarify");
  expect(noMatch.task.places).toEqual(state.places);
});

test("overwritten answers use the edited current reading and clearing removes the earlier operands", async () => {
  const state = { ...base, metric: "sum", from: 9, to: 14, hour: 9 };
  const previous = entry({ date: prior, metric: "sum", from: 9, to: 14, hour: 9 });
  const replaced = { result: state };
  const next = await compareHistory(state, [previous, replaced]);
  expect(next.comparison).toEqual({ kind: "dates", dates: [prior, date] });
  expect(next.task).toMatchObject({ metric: "sum", from: 9, to: 14 });
  const cleared = await compareHistory(state, []);
  expect(cleared.issue).toBe("clarify");
  expect(cleared.comparison).toBeUndefined();
});

test("an ordinary selected pair is compared when history has no matching reading", async () => {
  const state = { ...base, places: sites };
  const next = await compareHistory(state, [entry({ hour: 11 }), entry({ hour: 12 })]);
  expect(next.issue).toBeFalsy();
  expect(next.comparison).toBeUndefined();
  expect(next.task).toMatchObject({ places: sites, view: "compare" });
});
