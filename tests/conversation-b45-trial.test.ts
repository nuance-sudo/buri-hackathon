/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyB45, b45Input, b45Options, requestB45 } from "../apps/web/src/conversation/b45-trial.js";
import { initialSelection, type SharedSelection } from "../apps/web/src/conversation/selection-state.js";
import type { DemoData } from "../apps/web/src/conversation/snapshot.js";
// @ts-expect-error Synthetic fixture.
import { fixture } from "../tools/conversation-eval/replay.mjs";
// @ts-expect-error Synthetic dialogues.
import { cases } from "../tools/b45/cases.mjs";

const date = "2026-06-13", previous = "2026-06-12", today = "2026-06-14";
const origin = "https://example.fn.lambda-web.ap-northeast-1.on.aws";
const auth = { token: "test", apiOrigin: origin, onUnauthorized: vi.fn() };
const signal = new AbortController().signal;
type Log = Parameters<typeof b45Input>[1];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

function session() {
  const data: DemoData = fixture();
  data.calendar.today = today;
  data.predictions.set(today, data.predictions.get(date)!);
  (data.calendar.predicted as Set<string>).add(today);
  const base = initialSelection(data.sites, date, data.version);
  const first: SharedSelection = { ...base, view: "find", places: [data.sites[8]] };
  const second: SharedSelection = { ...first, places: [data.sites[19]] };
  const pair: SharedSelection = { ...first, view: "compare", places: [first.places[0], second.places[0]] };
  return { data, base, first, second, pair };
}
const body = (current: SharedSelection, text = "この条件で") =>
  b45Input(text, [{ result: current }], current, today);

describe("B-4 dialogue state", () => {
  it("projects the seven synthetic dialogues from actual local actions, including clarifications and analysis", async () => {
    // Scripted IDs exercise the client only. No labels go in the input.
    let { data, base: current } = session();
    const log: Log = [];
    for (const example of cases) {
      const { text, id, turn } = example;
      if (turn === 1) {
        ({ data, base: current } = session());
        data.days.set(previous, data.days.get(date)!);
        (data.calendar.observed as Set<string>).add(previous);
        log.length = 0;
      }
      const input = b45Input(text, log, current, today);
      expect(input, text).toEqual(example.body);
      const b45 = { id };
      if (id.startsWith("ask:")) {
        log.push({ result: current, issue: "notice", request: { b45 } });
      } else if (id === "reason" || id === "event") {
        log.push({ result: current, mode: "agent", request: { b45, b45ReadOnly: true } });
      } else {
        const req = await applyB45(id, input, current, data, signal);
        expect(req, text).toBeDefined();
        current = req!.task;
        log.push({ result: current, request: { b45 }, query: text, comparison: req!.comparison });
        if (id === "today") expect(current).toMatchObject({ date: today, forecast: true, view: "compare" });
        if (id === "age:3") expect(current).toMatchObject({ date: previous, view: "compare", age: 3 });
      }
    }
  });

  it("never borrows default pins or stale selections and cuts off at a manual edit", () => {
    const { base, first, second } = session();
    const issue = { result: first, issue: "notice", request: { b45: { id: "ask:partner" } } };
    const empty = [{ places: [], date, hour: 11, age: null }];
    expect(body(base).history).toEqual(empty);
    expect(b45Input("比較", [issue], second, today)).toEqual({ ...body(base), text: "比較" });
    const log = [{ result: first }, issue, { result: second, manual: true }];
    expect(b45Input("比較", log, second, today)).toEqual(body(second, "比較"));
    expect(body({ ...first, metric: "sum" }).history).toEqual(empty);
    expect(b45Input("比較", [{ result: first }, { result: { ...first, version: "old" } }, { result: second }],
      second, today)).toEqual(body(second, "比較"));
  });

  it("keeps the last eight distinct consecutive readings and retracts corrections without changing the log", () => {
    const { first, second, pair } = session();
    const log = [{ result: first }, { result: first }, { result: second }, { result: pair, query: "やっぱり両方" }];
    expect(b45Input("再表示", log, pair, today).history.map(row => row.places)).toEqual([["09"], ["09", "20"]]);
    expect(log).toHaveLength(4);
    const many = Array.from({ length: 10 }, (_, i) => ({ result: { ...first, hour: i + 5 } }));
    expect(b45Input("再表示", many, many[9].result, today).history.map(p => p.hour)).toEqual([7, 8, 9, 10, 11, 12, 13, 14]);
  });
});

describe("B-4 application", () => {
  it("preserves hour comparisons through location and attribute changes, and clears them on an explicit hour", async () => {
    const { data, first, second } = session();
    const hours = await applyB45("hour:13", body(first, "13時と比較"), first, data, signal);
    const current = hours!.task;
    const input = b45Input("中央通りでも同じ二つの時間で", [{ result: current, comparison: hours!.comparison }], current, today);
    expect(input.history[0].compareHour).toBe(13);
    expect(await applyB45("repeat:20", input, current, data, signal))
      .toMatchObject({ task: { places: second.places }, comparison: { kind: "hours", dates: [date], slots: [13, 11] } });
    expect(await applyB45("age:9", input, current, data, signal))
      .toMatchObject({ task: { age: 9 }, comparison: hours!.comparison });
    expect(await applyB45("time:18", { ...input, text: "18時は" }, current, data, signal))
      .toMatchObject({ task: { hour: 18 }, comparison: undefined });
  });

  it("checks calendar, attributes and both sites, rejects missing values and accepts zero", async () => {
    const { data, pair, first } = session();
    const ensure = vi.spyOn(data, "ensure");
    expect(await applyB45("previous", body(pair), pair, data, signal)).toBeUndefined();
    expect(await applyB45("date:" + previous, body(first), first, data, signal)).toBeUndefined();
    expect(ensure).not.toHaveBeenCalled();
    expect(await applyB45("time:14", body(pair, "14時"), pair, data, signal)).toBeUndefined();
    expect(await applyB45("time:15", body(pair, "15時"), pair, data, signal))
      .toMatchObject({ task: { hour: 15, places: pair.places } });
    data.days.get(date)!.hasAttributes = false;
    expect(await applyB45("age:3", body(pair), pair, data, signal)).toBeUndefined();
    const aged = { ...pair, age: 0 };
    expect(await applyB45("age:all", body(aged), aged, data, signal)).toMatchObject({ task: { age: null } });
    expect(await applyB45("today", body(aged), aged, data, signal)).toBeUndefined();
    expect(pair.hour).toBe(11);
  });

  it("checks both operands in comparisons, including when repeating at another site", async () => {
    const { data, first } = session();
    const current = { ...first, hour: 14 };
    const older = { ...current, date: "2026-06-06" };
    const input = b45Input("比較", [{ result: older }, { result: current }], current, today);
    const result = await applyB45("date:" + older.date, input, current, data, signal);
    expect(result?.comparison).toEqual({ kind: "dates", dates: [older.date, date] });
    const next = b45Input("中央通りで", [{ result: current, comparison: result!.comparison }], current, today);
    expect(await applyB45("repeat:20", next, current, data, signal)).toBeUndefined();
    data.days.get(older.date)!.hasAttributes = false;
    expect(await applyB45("age:3", next, current, data, signal)).toBeUndefined();
    expect(await applyB45("time:18", { ...next, text: "18時" }, current, data, signal))
      .toMatchObject({ task: { hour: 18 }, comparison: result!.comparison });
  });

  it("prefers actual data, then checks both forecasts and never guesses a missing day", async () => {
    const { data, pair } = session();
    data.calendar.today = date;
    expect(await applyB45("today", { ...body(pair), today: date }, pair, data, signal))
      .toMatchObject({ task: { date, forecast: false } });
    data.calendar.today = today;
    data.predictions.get(today)!.sites.splice(19, 1);
    expect(await applyB45("today", body(pair), pair, data, signal)).toBeUndefined();
    (data.calendar.predicted as Set<string>).delete(today);
    expect(await applyB45("today", body(pair), pair, data, signal)).toBeUndefined();
  });

  it("rejects unoffered operations, stale conditions and aborted data loads", async () => {
    const { data, first, second } = session();
    const input = body(first);
    for (const id of ["pair:09:20", "age:10", "hour:13", "none", "standard", "ask:place"])
      await expect(applyB45(id, input, first, data, signal)).rejects.toThrow();
    for (const p of [second, { ...first, all: true }, { ...first, hour: 12 }, { ...first, version: "old" }])
      await expect(applyB45("keep", input, p, data, signal)).rejects.toThrow("Stale");
    const controller = new AbortController();
    vi.spyOn(data, "ensure").mockImplementationOnce(async () => controller.abort());
    await expect(applyB45("keep", input, first, data, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("refuses to round an unavailable historical hour into the next observation window", async () => {
    const { data, first } = session();
    const past = { ...first, date: "2024-03-31", hour: 3 };
    const ensure = vi.spyOn(data, "ensure");
    expect(await applyB45("today", body(past), past, data, signal)).toBeUndefined();
    expect(ensure).not.toHaveBeenCalled();
  });
});

describe("B-5 local clarification", () => {
  it("offers only the relevant sites or ages and rejects unrelated options", async () => {
    const { data, base, first } = session();
    const input = body(base);
    expect(b45Options("ask:place", input)).toHaveLength(27);
    expect(b45Options("ask:north", input).map(c => c.id)).toEqual(["show:03", "show:04", "show:05"]);
    expect(b45Options("ask:age", body(first)).map(c => c.id))
      .toEqual(["age:0", "age:1", "age:2", "age:3", "age:4", "age:5", "age:6", "age:7", "age:all"]);
    expect(await applyB45("show:04", input, base, data, signal, "ask:north"))
      .toMatchObject({ task: { places: [data.sites[3]] } });
    await expect(applyB45("show:09", input, base, data, signal, "ask:north")).rejects.toThrow();
    await expect(applyB45("age:3", input, base, data, signal, "ask:age")).rejects.toThrow();
  });

  it("pairs recent partners with the last focus and allows a local pick outside the model menu", async () => {
    const { data, first, pair } = session();
    const input = body(first);
    const pick = "pair:20:09";
    expect(b45Options("ask:partner", input)).toHaveLength(26);
    await expect(applyB45(pick, input, first, data, signal)).rejects.toThrow();
    expect(await applyB45(pick, input, first, data, signal, "ask:partner"))
      .toMatchObject({ task: { places: [...pair.places].reverse(), view: "compare" } });
    const earlier = { ...first, places: [data.sites[10]] };
    const history = b45Input("比べて", [{ result: earlier }, { result: first }, { result: pair }], pair, today);
    expect(b45Options("ask:partner", history).map(c => c.id)).toEqual(["pair:09:20", "pair:11:20"]);
    await expect(applyB45("pair:12:20", history, pair, data, signal, "ask:partner")).rejects.toThrow();
  });
});

describe("B-4 request", () => {
  it("sends the validated request once and uses only local labels", async () => {
    vi.stubEnv("VITE_CONVERSATION_ORIGIN", origin);
    const input = body(session().base, "マルートは？");
    const send = vi.fn(async () => Response.json({ id: "show:09", description: "external" }));
    vi.stubGlobal("fetch", send);
    const result = await requestB45(auth, input, signal);
    expect(send).toHaveBeenCalledExactlyOnceWith(origin + "/conversation", expect.objectContaining({
      method: "POST", credentials: "omit", redirect: "error", body: JSON.stringify(input),
      headers: { authorization: "Bearer test", "content-type": "application/json" },
    }));
    expect(result.id).toBe("show:09");
    expect(result.choices.find(c => c.id === result.id)?.description).toContain("マルート");
  });

  it("blocks unauthorized requests and rejects fabricated or late replies without retry", async () => {
    vi.stubEnv("VITE_CONVERSATION_ORIGIN", origin);
    const input = body(session().base);
    const send = vi.fn(async () => Response.json({ id: "pair:09:20" }));
    vi.stubGlobal("fetch", send);
    for (const change of [{ guest: true }, { eventOpen: true }, { token: "" }])
      await expect(requestB45({ ...auth, ...change }, input, signal)).rejects.toThrow();
    await expect(requestB45(auth, { ...input, text: " " }, signal)).rejects.toThrow();
    vi.stubEnv("VITE_CONVERSATION_ORIGIN", "https://example.org");
    await expect(requestB45(auth, input, signal)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    vi.stubEnv("VITE_CONVERSATION_ORIGIN", origin);
    await expect(requestB45(auth, input, signal)).rejects.toThrow("Invalid");
    send.mockImplementationOnce(async () => Response.json({ code: "DAILY_USER_LIMIT" }, { status: 429 }));
    await expect(requestB45(auth, input, signal)).rejects.toMatchObject({ name: "DailyLimit" });
    const controller = new AbortController();
    send.mockImplementationOnce(async () => {
      controller.abort();
      return Response.json({ id: "show:04" });
    });
    await expect(requestB45(auth, input, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(send).toHaveBeenCalledTimes(3);
  });
});
