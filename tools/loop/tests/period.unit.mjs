import { expect, test } from "vitest";
import { createConversation } from "../../../apps/web/src/conversation/conversation.js";
import { periodAnswer } from "../../../apps/web/src/conversation/period-answer.ts";

const date = "2026-12-19";
const sites = ["06", "09", "17"].map((locationId, i) => ({
  locationId, displayName: "Synthetic " + locationId, areaId: i < 2 ? "1" : "2",
}));
const days = new Map(["2026-01-09", "2026-01-16", "2026-12-12", "2026-12-14", "2026-12-18", date].map(key => [key, {
  hasAttributes: true,
  observe: (site, hour) => {
    if (key === "2026-12-12") return site.locationId === "09" ? null : 0;
    return hour === 17 ? 10 : 1;
  },
}]));
const data = {
  sites, days, measured: new Map(), ensure: async () => {},
  calendar: { latest: date, today: date, observed: new Set(days.keys()), predicted: new Set([date]) },
};
const base = { date, forecast: false, places: sites.slice(1), age: null, view: "home", metric: "hour", hour: 11, from: 5, to: 23 };
const ask = (text, state = base, log = []) =>
  createConversation(data, base.places, log).route(text, state, new AbortController().signal);
const rows = req => periodAnswer(data, req.task, req.comparison, "", site => site.locationId).table.rows;

test("date comparisons keep the station scope, skip one-sided cameras and include a measured zero", async () => {
  const a = (await ask("土曜日の富山駅の17時の人通り", { ...base, view: "filter", age: 3 })).task;
  const b = (await ask("先週の土曜日は？", a)).task;
  const result = await ask("比較", b, [{ result: a }, { result: b }]);
  expect(result.task).toMatchObject({ areaIds: ["1"], age: 3, hour: 17 });
  expect(rows(result)).toEqual([["富山駅周辺", "0件", "10件", "+10件"]]);
  const january = await ask("2026/1/9の富山駅の人通り");
  const next = await ask("翌週と比較", january.task);
  expect(next.comparison.dates).toEqual(["2026-01-09", "2026-01-16"]);
  expect(next.task).toMatchObject({ metric: "sum", from: 5, to: 23, areaIds: ["1"] });
});

test("area hour pairs compare slots, while an unqualified single point cannot invent a second point", async () => {
  expect(rows(await ask("富山駅の12時と17時を比較"))).toEqual([["富山駅周辺", "2件", "20件", "+18件"]]);
  const point = (await ask("マルート前の17時")).task;
  expect(await ask("比較", point, [{ result: point }])).toMatchObject({ issue: "clarify", task: { places: [sites[1]] } });
});

test("weekday totals skip unobserved days and keep the south camera", async () => {
  const req = await ask("富山駅南側の平日の平均");
  expect(req.task.date).toBe("2026-12-18");
  expect(rows(req)).toEqual([["06", "28件", "2/5日"]]);
  expect((await ask("平日の平均気温")).comparison).toBeUndefined();
});

test("forecast comparison survives an attribute clarification and requires one interval", async () => {
  const query = "12/19の駅前の30代の予測と実測の比較";
  const req = await ask(query);
  expect(req.issue).toBe("notice");
  const next = await ask("全体で", base, [{ query, resume: req.task, result: base, resumeForecast: req.resumeForecast }]);
  expect(next.comparison).toEqual({ kind: "forecast", dates: [date] });
  expect(next.task).toMatchObject({ areaIds: ["1"], age: null, metric: "sum" });
  expect((await ask("マルート前の12時と13時の予測と実測の比較")).issue).toBe("notice");
});
