/// <reference types="vite/client" />
import { afterEach, expect, it, vi } from "vitest";
import { initialSelection } from "../apps/web/src/conversation/selection-state.js";
import { assertPlan, resolveTurn } from "../apps/web/src/conversation/decision.js";
import { periodAnswer } from "../apps/web/src/conversation/period-answer.js";
// @ts-expect-error JavaScript interpreter used by the browser.
import { createConversation } from "../apps/web/src/conversation/conversation.js";
// @ts-expect-error Synthetic map fixture.
import { fixture } from "../tools/conversation-eval/replay.mjs";

const a = "2026-12-18", b = "2026-12-19";
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function session(missing = false) {
  vi.stubEnv("VITE_PUBLIC_SITE", "true").stubEnv("VITE_CONVERSATION_ORIGIN",
    "https://example.fn.lambda-web.ap-northeast-1.on.aws");
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected model request"); }));
  const data = fixture();
  data.calendar.latest = data.calendar.today = b;
  for (const date of [a, b]) {
    data.calendar.observed.add(date);
    // Synthetic distribution with the two totals from the reported dialogue.
    data.days.set(date, { hasAttributes: true, observe(_: unknown, hour: number) {
      if (missing && date === a && hour === 8) return null;
      return hour === 8 ? date === a ? 1235 : 162 : 70;
    } });
    data.weatherByDate.set(date, [{ stationId: "test", qualityFlag: "normal",
      metricKey: "air_temperature_c", hourJst: 8, value: date === a ? 7 : 5 }]);
  }
  let base = initialSelection(data.sites, b, data.version);
  const log: { query: string; result: typeof base; issue?: string; manual?: boolean }[] = [];
  async function send(text: string) {
    const app = createConversation(data, [data.sites[16], data.sites[19]], log);
    const signal = new AbortController().signal;
    const req = await app.route(text, base, signal);
    const result = await resolveTurn({ text, req, base, log, signal, phase: "submit", reroute: app.route,
      auth: { token: "fixture", onUnauthorized: vi.fn() } });
    if (!result.issue) {
      assertPlan(result.task, data.sites);
      base = { ...base, ...result.task, area: result.task.area === "1" || result.task.area === "2" ? result.task.area : null, zoom: 0, revision: base.revision + 1 };
    }
    const answer = "comparison" in result && result.comparison ? periodAnswer(data, base, result.comparison, "", app.name) : undefined;
    log.push({ query: text, ...result, result: base });
    return { base, answer, result };
  }
  return { send, data, log };
}

it("explains the last two daily totals and retains only the underground camera", async () => {
  const { send } = session();
  await send("12/18の地下道の人通り");
  await send("12/19は？");
  const { base, answer, result } = await send("この差はどうして起きたんだろう？");
  expect("purpose" in result && result.purpose).toBe("explain.result");
  expect(base.places.map(p => p.locationId)).toEqual(["08"]);
  expect(base).toMatchObject({ date: b, from: 5, to: 23, metric: "sum" });
  expect(answer?.table?.rows[0]?.slice(1)).toEqual(["2,495件", "1,422件", "-1,073件"]);
  for (const phrase of ["金曜", "土曜", "-43%", "8時台", "7℃から5℃", "断定できません"])
    expect(answer?.body).toContain(phrase);
});

it("compares explicitly in either order and keeps both dates for a follow-up", async () => {
  const { send } = session();
  const first = await send("12/18と12/19の地下道の人通りの差");
  expect("comparison" in first.result && first.result.comparison?.dates).toEqual([a, b]);
  expect(first.base.places.map(p => p.locationId)).toEqual(["08"]);
  expect(first.answer?.body).toContain("1,073件減少");
  expect((await send("なぜ？")).answer?.body).toContain("8時台");
  expect((await send("12/19と12/18の地下道を比較して")).answer?.table).toEqual(first.answer?.table);
});

it("keeps the time and age filters through a four-turn comparison without weather", async () => {
  const { send, data } = session();
  data.weatherByDate.clear();
  await send("12/18の地下道、8時台の30代の通過数");
  await send("12/19は？");
  await send("比較して");
  const { base, answer } = await send("その理由は？");
  expect(base).toMatchObject({ hour: 8, age: 3, metric: "hour" });
  expect(answer?.table?.head.slice(1, 3)).toEqual([a, b]);
  expect(answer?.body).toContain("そろっていません");
});

it("does not explain an incomplete observation as a decrease", async () => {
  const { send } = session(true);
  const { answer } = await send("12/18と12/19の地下道の人通りの差はなぜ？");
  expect(answer?.body).toContain("比較できません");
  expect(answer?.body).not.toContain("減少");
});

it.each(["12/19のマリエは？", "12/19の女性だけは？", "12/19の10時は？"])(
  "asks rather than comparing incompatible readings after %s", async next => {
    const { send } = session();
    await send("12/18の地下道の人通り");
    const previous = await send(next);
    const { result, base } = await send("この差はなぜ？");
    expect(result.issue).toBeTruthy();
    expect(base).toBe(previous.base);
  });

it("does not reuse a date pair across manual navigation", async () => {
  const { send, log } = session();
  const original = await send("12/18と12/19の地下道の人通りの差");
  log.push({ manual: true, query: "", result: original.base });
  const follow = await send("この差はどうして？");
  expect(follow.result.issue).toBeTruthy();
  expect(follow.base).toBe(original.base);
});

it("does not divide by zero or invent a rate", async () => {
  const { send, data } = session();
  data.days.get(a).observe = () => 0;
  await send("12/18の地下道の人通り");
  await send("12/19は？");
  const { answer } = await send("何パーセント増えた？");
  expect(answer?.body).toContain("1,422件増加");
  expect(answer?.body).toContain("増減率は算出できません");
});

it("does not replace either day with a different date after clarification", async () => {
  const { send } = session();
  const { base } = await send("12/18の地下道の人通り");
  const invalid = await send("12/17と12/19の差");
  expect(invalid.result.issue).toBeTruthy();
  expect(invalid.base).toBe(base);
  expect((await send("この差はなぜ？")).result.issue).toBeTruthy();
});
