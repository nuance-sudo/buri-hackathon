import { describe, expect, it, vi } from "vitest";
// @ts-expect-error Evaluation-only JS.
import { candidates, extract } from "../tools/conversation-eval/spans.mjs";
import { selectedText } from "../apps/web/src/conversation/span-trial.js";
import { readTime } from "../src/conversation/time.js";
import { decisionRequest } from "../src/conversation/models.js";
import type { Turn } from "../src/conversation/contract.js";

const purpose = decisionRequest({ version: 2 } as Turn).questions[0];
const settings = { purpose, threshold: .8, decisionsOnly: true, directSpans: true };
type ChoiceQuestion = { name: string; choices: { value: string }[] };
type Span = { id: string; sentence: string; start: number; end: number; text: string };
type Pick = { field: string; op: string; span: string; meaning?: string };

async function fixed(text: string, pending?: string) {
  const event: Record<string, unknown> = {};
  const result = await extract({ text, history: [], pending }, event, settings);
  const picks = result.picks?.map((p: Pick) => {
    const [start, end] = p.span.slice(1).split("_").map(Number);
    return { field: p.field, op: p.op, meaning: p.meaning, text: text.slice(start, end) };
  });
  return { result, event, picks };
}

describe("目的と8項目の語句を一度に選択", () => {
  it("shares every span and locks the selected purpose and positions before asking operations", async () => {
    const text = "17時。やっぱり16時台で。";
    const { words } = await candidates(text) as { words: Span[] };
    const event: Record<string, unknown> = {};
    const decide = vi.fn(async (data: Record<string, unknown>, qs: ChoiceQuestion[]) => {
      if (qs[0].name === "purpose") {
        expect(qs).toHaveLength(9);
        expect(qs.slice(1).map(q => q.name)).toEqual([
          "span_place", "span_date", "span_time", "span_age", "span_metric", "span_baseline", "span_ratio", "span_forecast",
        ]);
        const domain = [...words.map(w => w.id), "none", "unavailable"];
        for (const q of qs.slice(1)) expect(q.choices.map(c => c.value)).toEqual(domain);
        expect(data.candidates).toEqual(Object.fromEntries(words.map(({ id, ...w }) => [id, w])));
        return Object.fromEntries(qs.map(({ name }) => [name, {
          choice: name === "purpose" ? "read.value" : name === "span_time" ? "T8_12" : "none",
          confidence: name === "span_time" ? null : .05,
        }]));
      }
      expect(qs.map(q => q.name)).toEqual(["op_time", "meaning_time"]);
      expect(data.previous).toMatchObject({ purpose: "read.value", span_time: "T8_12", span_place: "none" });
      expect(data.candidates).toEqual({ T8_12: { sentence: "S1", start: 8, end: 12, text: "16時台" } });
      return { op_time: { choice: "SET" }, meaning_time: { choice: "hour", confidence: .8 } };
    });
    const review = vi.fn();
    const result = await extract({ text, history: [] }, event, { ...settings, decide, review });
    expect(result).toEqual({
      purpose: "read.value", picks: [{ field: "time", op: "SET", meaning: "hour", span: "T8_12" }],
    });
    expect(event.first).toMatchObject({
      purpose: { choice: "read.value", confidence: .05 }, span_time: { choice: "T8_12", confidence: null },
      op_time: { choice: "SET", confidence: null }, meaning_time: { choice: "hour", confidence: .8 },
    });
    expect(event.required).toHaveLength(11);
    expect(event.requests).toHaveLength(2);
    expect(event.sentenceCount).toBe(2);
    expect(decide).toHaveBeenCalledTimes(2);
    expect(review).not.toHaveBeenCalled();
    expect(selectedText(text, result.picks, result.purpose)).toBe("16時台");
  }, 30000);

  it("omits the second request if all eight fields are absent", async () => {
    const decide = vi.fn(async (_: unknown, qs: ChoiceQuestion[]) => Object.fromEntries(qs.map(({ name }) =>
      [name, { choice: name === "purpose" ? "explain.result" : "none", confidence: .01 }])));
    const event: Record<string, unknown> = {};
    expect(await extract({ text: "人通りが増えた要因は分かる？", history: [] }, event,
      { ...settings, decide })).toEqual({ purpose: "explain.result", picks: [] });
    expect(decide).toHaveBeenCalledOnce();
    expect(event.requests).toHaveLength(1);
    expect(event.required).toHaveLength(9);
  });

  it("fails closed on unavailable evidence and operations, and rejects choices outside the supplied domain", async () => {
    const text = "17時。やっぱり16時台で。";
    const event: Record<string, unknown> = {};
    const run = (key: string, choice: string, log = {}) => extract({ text, history: [] }, log, {
      ...settings, decide: (_: unknown, qs: ChoiceQuestion[]) => Object.fromEntries(qs.map(({ name }) => [name, {
        choice: name === key ? choice : ({
          purpose: "read.value", span_time: "T8_12", op_time: "SET", meaning_time: "hour",
        } as Record<string, string>)[name] ?? "none", confidence: .01,
      }])),
    });
    expect(await run("span_time", "unavailable")).toEqual({ ask: true });
    expect(await run("op_time", "UNKNOWN")).toEqual({ ask: true });
    expect(await run("meaning_time", "unavailable")).toEqual({ ask: true });
    await expect(run("span_time", "T999_1000", event)).rejects.toThrow("Out of domain");
    expect(event.invalidFields).toEqual(["span_time"]);
    expect(event.first).not.toHaveProperty("span_time");
    expect(event.first).toHaveProperty("span_place.choice", "none");
    await expect(run("op_time", "REPLACE")).rejects.toThrow("Out of domain");
    await expect(extract({ text, history: [] }, {}, { ...settings, decisionsOnly: false }))
      .rejects.toThrow("Direct spans require Decisions-only");
  });
});

describe("原文から選んだ語句の適用", () => {
  it("selects the camera and time independently, including a repeat of the current hour", async () => {
    const { picks, result } = await fixed("CICの朝8時の通過数は？");
    expect(picks).toEqual([
      { field: "place", op: "SET", text: "CIC", meaning: undefined },
      { field: "time", op: "SET", text: "朝8時", meaning: "hour" },
    ]);
    expect(selectedText("CICの朝8時の通過数は？", result.picks, result.purpose)).toBe("CIC、朝8時");
  });

  it("keeps proportion evidence and uses it for the purpose", async () => {
    const { picks, result } = await fixed("通過数の10パーセントを目安に試食を何個準備する？");
    expect(picks).toEqual([{ field: "ratio", op: "SET", text: "10パーセント", meaning: undefined }]);
    expect(result.purpose).toBe("derive.proportion");
  });

  it("selects separate evidence for a time range and cumulative aggregation", async () => {
    const { picks, result } = await fixed("8:00から11:00までの累計をお願い");
    expect(picks).toEqual([
      { field: "time", op: "SET", text: "8:00から11:00まで", meaning: "range" },
      { field: "metric", op: "SET", text: "累計", meaning: "sum" },
    ]);
    expect(selectedText("8:00から11:00までの累計をお願い", result.picks, result.purpose))
      .toBe("8:00から11:00まで、累計");
  });

  it("selects both ends of a two-hour comparison", async () => {
    const { picks } = await fixed("18時台と20時台の差を出してほしい");
    expect(picks).toEqual([
      { field: "time", op: "SET", text: "18時台と20時台", meaning: "pair" },
      { field: "baseline", op: "SET", text: "18時台と20時台", meaning: "pair" },
    ]);
  });

  it("uses the final correction and preserves an explicit KEEP or CLEAR separately", async () => {
    const text = "6月6日の30代。17時、やっぱり13時台で。";
    const { result } = await fixed(text);
    expect(selectedText(text, result.picks, result.purpose)).toBe("6月6日、30代、13時台");
    expect((await fixed("平均で。やっぱりトータルで。")).picks).toEqual([
      { field: "metric", op: "SET", text: "トータル", meaning: "sum" },
    ]);
    expect((await fixed("時刻は変えずに予測の数値を表示して")).picks).toEqual([
      { field: "time", op: "KEEP", text: "時刻は変えずに", meaning: "unavailable" },
      { field: "forecast", op: "SET", text: "予測", meaning: "forecast" },
    ]);
    expect((await fixed("時間指定だけ外して")).picks).toEqual([
      { field: "time", op: "CLEAR", text: "時間指定だけ外して", meaning: "unavailable" },
    ]);
  });

  it("keeps the pending start when supplying an end hour", async () => {
    const text = "14時台まで";
    const pending = "12時から合計で";
    const { result, picks } = await fixed(text, pending);
    expect(picks).toEqual([{ field: "time", op: "SET", text, meaning: "range" }]);
    const compiled = selectedText(text, result.picks, result.purpose);
    expect(readTime(compiled, 8, pending)).toMatchObject({ kind: "range", from: 12, to: 14 });
  });
});
