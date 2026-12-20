import { expect, test } from "vitest";
import { createConversation } from "../../../apps/web/src/conversation/conversation.js";
import { readTools } from "../../../apps/web/src/conversation/read-tools.ts";

test("area totals include zero and exclude only sites without a complete interval", () => {
  const sites = [[0, 0, 0], [2, null, 4], [1, 1, 2], [1, 1, 2]].map(values => ({ areaId: "1", values }));
  const day = { observe: (site, hour) => site.values[hour] };
  const { areaTotal } = readTools({ sites, days: new Map([["2026-06-13", day]]) });
  const plan = { date: "2026-06-13", hour: 0, from: 0, to: 2, metric: "hour" };
  expect(areaTotal(plan, "1")).toEqual({ value: 4, sites });
  expect(areaTotal({ ...plan, metric: "sum" }, "1")).toEqual({ value: 8, sites: [sites[0], sites[2], sites[3]] });
  expect(areaTotal({ ...plan, metric: "mean" }, "1").value).toBe(2.7);
  expect(areaTotal(plan, "2")).toEqual({ value: null, sites: [] });
});

test("area names select groups at the current time, including a comparison across turns", async () => {
  const date = "2026-06-13";
  const sites = ["09", "17"].map((locationId, i) => ({
    locationId, displayName: "Synthetic " + locationId, areaId: String(i + 1),
  }));
  const { route } = createConversation({
    sites, calendar: { latest: date, today: date, observed: new Set([date]), predicted: new Set() },
    ensure: async () => {}, days: new Map([[date, { hasAttributes: true, observe: () => 1 }]]),
  }, sites, []);
  const base = { date, age: null, places: sites, view: "home", metric: "hour", hour: 11, from: 0, to: 23 };
  const signal = new AbortController().signal;
  const first = await route("駅前エリアの合計", base, signal);
  expect(first.task).toMatchObject({ areaIds: ["1"], metric: "hour", hour: 11 });
  expect((await route("総曲輪エリアと比較", first.task, signal)).task.areaIds).toEqual(["1", "2"]);
  expect((await route("総曲輪エリア、富山駅前エリア", base, signal)).task.areaIds).toEqual(["2", "1"]);
  expect((await route("駅前エリアのランキング", base, signal)).task).toMatchObject({ view: "rank", area: "1" });
});

test("all-day totals and peaks ignore overnight values from April 2024", async () => {
  const date = "2024-04-01";
  const sites = [{ locationId: "09", displayName: "Synthetic 09", areaId: "1" }];
  const data = {
    sites, calendar: { latest: date, today: date, observed: new Set([date]), predicted: new Set() },
    ensure: async () => {}, days: new Map([[date, { observe: (_, hour) => hour < 5 ? 100 : hour }]]),
  };
  const { route } = createConversation(data, sites, []);
  const base = { date, places: sites, age: null, view: "home", metric: "hour", hour: 11, from: 5, to: 23 };
  const { task } = await route("終日の合計", base, new AbortController().signal);
  expect(task).toMatchObject({ from: 5, to: 23, metric: "sum" });
  const { read, peak } = readTools(data);
  expect(read(task, sites[0])).toBe(19 * 14);
  expect(read({ ...task, metric: "mean" }, sites[0])).toBe(14);
  expect(peak(task)).toBe(23);
});
