/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyB3, b3History, b3Input, requestB3 } from "../apps/web/src/conversation/b3-trial.js";
import { initialSelection, type SharedSelection } from "../apps/web/src/conversation/selection-state.js";
import type { DemoData } from "../apps/web/src/conversation/snapshot.js";
import type { B3Request } from "../src/conversation/b3.js";
// @ts-expect-error Synthetic data.
import { fixture } from "../tools/conversation-eval/replay.mjs";

const date = "2026-06-13";
const previous = "2026-06-12";
const origin = "https://example.fn.lambda-web.ap-northeast-1.on.aws";
const auth = { token: "test", apiOrigin: origin, onUnauthorized: vi.fn() };
const signal = new AbortController().signal;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

function session() {
  const data: DemoData = fixture();
  const base = initialSelection(data.sites, date, data.version);
  const first: SharedSelection = { ...base, view: "find", places: [data.sites[8]] };
  const current: SharedSelection = { ...first, places: [data.sites[3]], revision: 1 };
  const pair: SharedSelection = { ...current, view: "compare", places: [first.places[0], current.places[0]] };
  const log = [{ result: first }, { result: current }];
  return { data, base, first, current, pair, log };
}

describe("B-3 history", () => {
  it("uses the latest eight committed readings and omits the default pins and stale selections", () => {
    const { base, current, log } = session();
    const entries = Array.from({ length: 9 }, (_, i) => ({ result: { ...current, hour: i + 5 } }));
    expect(b3History(entries, entries[8].result).map(row => row.hour)).toEqual([6, 7, 8, 9, 10, 11, 12, 13]);
    expect(b3History([{ result: base }], base)).toEqual([]);
    expect(b3History(log, { ...current })).toEqual([]);
  });

  it("starts at the last manual edit and removes a retracted reading", () => {
    const { first, current, log } = session();
    const last = { ...current, hour: 12 };
    const manual = b3History([log[0], { result: current, manual: true }, { result: last }], last);
    expect(manual.map(row => row.places)).toEqual([["04"], ["04"]]);
    const corrected = b3History([...log, { result: last, query: "やっぱり12時" }], last);
    expect(corrected.map(row => row.places)).toEqual([["09"], ["04"]]);
    expect(corrected[0].hour).toBe(first.hour);
    expect(corrected[1].hour).toBe(12);
  });

  it("cuts off context at unsupported or unconfirmed observations", () => {
    const { first, current, log } = session();
    for (const skipped of [
      { result: first, issue: "notice" }, { result: first, mode: "agent" },
      { result: { ...first, version: "old" } }, { result: { ...first, forecast: true } },
      { result: { ...first, metric: "sum" as const } },
      { result: first, comparison: { kind: "hours" as const, dates: [date] as [string], slots: [11, 12] as [number, number] } },
    ]) {
      expect(b3History([log[0], skipped, log[1]], current)).toEqual([{ places: ["04"], date, hour: 11, age: null }]);
    }
  });
});

describe("B-3 input on ordinary submit", () => {
  it.each([
    "どっちが多い？",
    "その比較",
    "さっきと今ならどちらが混んでる？",
    "その一日前の人数を見たい",
    "最初に見た場所と比較",
    "前日は？",
    "二つの人通りにどれくらい開きがある？",
  ])("sends the ordered observations for %s", text => {
    const { current, log } = session();
    expect(b3Input(text, log, current, false)).toEqual({
      b3: true, phase: "submit", text,
      history: [
        { places: ["09"], date, hour: 11, age: null },
        { places: ["04"], date, hour: 11, age: null },
      ],
    });
  });

  it("keeps both places in the history for a follow-up about people in their 30s", () => {
    const { pair, log } = session();
    const text = "30代は？";
    expect(b3Input(text, [...log, { result: pair }], pair, false)).toEqual({
      b3: true, phase: "submit", text,
      history: [
        { places: ["09"], date, hour: 11, age: null },
        { places: ["04"], date, hour: 11, age: null },
        { places: ["09", "04"], date, hour: 11, age: null },
      ],
    });
  });

  it("requires a committed hourly observation", () => {
    const { current } = session();
    expect(b3Input("前日は？", [], current, false)).toBeUndefined();
    const forecast = { ...current, forecast: true };
    expect(b3Input("前日は？", [{ result: forecast }], forecast, false)).toBeUndefined();
    const ranking: SharedSelection = { ...current, view: "rank" };
    expect(b3Input("前日は？", [{ result: ranking }], ranking, false)).toBeUndefined();
  });

  it("leaves an explicit place, time or unsupported age filter to the regular route", () => {
    const { current, log, pair } = session();
    expect(b3Input("中央通りと比較", log, current, true)).toBeUndefined();
    expect(b3Input("18時は？", log, current, false)).toBeUndefined();
    expect(b3Input("20代は？", [{ result: pair }], pair, false)).toBeUndefined();
  });

  it.each(["何時が一番多い？", "どこが多い？", "来店人数は？", "前日のランキング", "ここの予測は？",
    "最初と今の場所、昨日の18時ならどっちが多かった？", "この地点の12月20日と比較"])(
    "preserves specialized or explicit queries for %s", text => {
      const { current, log } = session();
      expect(b3Input(text, log, current, false)).toBeUndefined();
    },
  );

  it("skips blank and overlong inputs", () => {
    const { current, log } = session();
    expect(b3Input("  ", log, current, false)).toBeUndefined();
    expect(b3Input("その比較" + "？".repeat(157), log, current, false)).toBeUndefined();
  });
});

describe("B-3 application", () => {
  it("applies a location comparison only from the offered history without mutating the map", async () => {
    const { data, log, current, pair } = session();
    const result = await applyB3("place:09", log, current, data, signal);
    expect(result).toMatchObject({ task: pair, operation: "place:09", mode: "component" });
    expect(current.places).toHaveLength(1);
    for (const id of ["place:20", "age:30", "none", "hour:12"]) {
      await expect(applyB3(id, log, current, data, signal)).rejects.toThrow("Stale B-3 choice");
    }
    await expect(applyB3("place:09", log, { ...current }, data, signal)).rejects.toThrow("Stale B-3 choice");
    await expect(applyB3("place:09", log, current, { ...data, version: "new" }, signal)).rejects.toThrow("Stale B-3 choice");
  });

  it("orders the dates and retains the current time and location for both comparisons", async () => {
    const { data, current } = session();
    const ensureMeasurements = vi.spyOn(data, "ensureMeasurements");
    const earlier = { ...current, date: "2026-06-06" };
    const hours = { ...current, hour: 18 };
    const log = [{ result: earlier }, { result: hours }, { result: current }];
    const byDate = await applyB3("date:2026-06-06", log, current, data, signal);
    expect(byDate).toMatchObject({ task: { date, hour: 11, places: current.places },
      comparison: { kind: "dates", dates: [earlier.date, date] } });
    expect(ensureMeasurements).toHaveBeenCalledWith([earlier.date, date], signal);
    const byHour = await applyB3("hour:18", log, current, data, signal);
    expect(byHour).toMatchObject({ task: { date, hour: 11, places: current.places },
      comparison: { kind: "hours", dates: [date], slots: [18, 11] } });
  });

  it("keeps both places when moving to the previous day and then filtering to the 30s", async () => {
    const { data, pair } = session();
    const day = data.days.get(date)!;
    data.days.set(previous, day);
    (data.calendar.observed as Set<string>).add(previous);
    const result = await applyB3("previous", [{ result: pair }], pair, data, signal);
    expect(result?.task).toMatchObject({ view: "compare", date: previous, hour: 11, places: pair.places });
    const task = result!.task;
    const filtered = await applyB3("age:30", [{ result: task }], task, data, signal);
    expect(filtered?.task).toMatchObject({ view: "compare", date: previous, age: 3, places: pair.places });
    expect(pair.age).toBeNull();
  });

  it("skips missing dates and observations, including a missing comparison operand, and accepts zero", async () => {
    const { data, current } = session();
    const ensure = vi.spyOn(data, "ensure");
    expect(await applyB3("previous", [{ result: current }], current, data, signal)).toBeUndefined();
    expect(ensure).not.toHaveBeenCalled();
    const missing = { ...current, places: [data.sites[19]], hour: 14 };
    const zero = { ...missing, hour: 15 };
    const log = [{ result: missing }, { result: zero }];
    expect(await applyB3("keep", [log[0]], missing, data, signal)).toBeUndefined();
    expect(await applyB3("hour:14", log, zero, data, signal)).toBeUndefined();
    expect(await applyB3("keep", log, zero, data, signal)).toMatchObject({ task: { hour: 15 } });
  });

  it("discards the result when loading finishes after cancellation", async () => {
    const { data, current, log } = session();
    const controller = new AbortController();
    vi.spyOn(data, "ensure").mockImplementationOnce(async () => controller.abort());
    await expect(applyB3("keep", log, current, data, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("B-3 request", () => {
  const body: B3Request = { b3: true, phase: "submit", text: "どっちが多い？",
    history: [{ places: ["09"], date, hour: 11, age: null }, { places: ["04"], date, hour: 11, age: null }] };

  it("posts the validated history once and returns the local descriptions", async () => {
    vi.stubEnv("VITE_CONVERSATION_ORIGIN", origin);
    const send = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ id: "place:09" }));
    vi.stubGlobal("fetch", send);
    const result = await requestB3(auth, body, signal);
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(origin + "/conversation", expect.objectContaining({
      method: "POST", credentials: "omit", redirect: "error", body: JSON.stringify(body),
      headers: { authorization: "Bearer test", "content-type": "application/json" },
    }));
    expect(result.id).toBe("place:09");
    expect(result.choices).toContainEqual({ id: "place:09", description: "マルート前と富山駅北口を比較" });
  });

  it("blocks guests, event access, missing tokens, invalid origins and invalid inputs before sending", async () => {
    vi.stubEnv("VITE_CONVERSATION_ORIGIN", origin);
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    for (const change of [{ guest: true }, { eventOpen: true }, { token: "" }]) {
      await expect(requestB3({ ...auth, ...change }, body, signal)).rejects.toThrow();
    }
    await expect(requestB3(auth, { ...body, text: " " }, signal)).rejects.toThrow();
    vi.stubEnv("VITE_CONVERSATION_ORIGIN", "https://example.org");
    await expect(requestB3(auth, body, signal)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it("rejects absent and unoffered model replies without resending", async () => {
    vi.stubEnv("VITE_CONVERSATION_ORIGIN", origin);
    for (const reply of [null, {}, { id: "place:20" }, { id: "B" }, { id: 1 }]) {
      const send = vi.fn(async () => Response.json(reply));
      vi.stubGlobal("fetch", send);
      await expect(requestB3(auth, body, signal)).rejects.toThrow("Invalid B-3 reply");
      expect(send).toHaveBeenCalledOnce();
    }
  });

  it("preserves the daily limit error and discards a response after cancellation", async () => {
    vi.stubEnv("VITE_CONVERSATION_ORIGIN", origin);
    const controller = new AbortController();
    const send = vi.fn(async () => Response.json({ code: "DAILY_USER_LIMIT" }, { status: 429 }));
    vi.stubGlobal("fetch", send);
    await expect(requestB3(auth, body, signal)).rejects.toMatchObject({ name: "DailyLimit" });
    send.mockImplementationOnce(async () => {
      controller.abort();
      return Response.json({ id: "keep" });
    });
    await expect(requestB3(auth, body, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(send).toHaveBeenCalledTimes(2);
  });
});
