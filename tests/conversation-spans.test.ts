import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error Evaluation-only JS.
import { candidates, checked, extract } from "../tools/conversation-eval/spans.mjs";
import { selectedText } from "../apps/web/src/conversation/span-trial.js";
import { decisionRequest } from "../src/conversation/models.js";
import type { Turn } from "../src/conversation/contract.js";

const purpose = decisionRequest({ version: 2 } as Turn).questions[0];
const input = { text: "17時。やっぱり16時台で。", history: [] };
const fixed = { purpose, threshold: .8 };

describe("原文の位置と有効な指定", () => {
  it("keeps 45 independently chosen positions in twelve synthetic requests", async () => {
    const cases = [
      ["6月6日", "マルート前", "30代", "朝8時"],
      ["6月12日", "北陸銀行", "総曲輪フェリオ", "7時台"],
      ["南口ロータリー", "女性", "18時台と20時台", "比較"],
      ["マリエ富山", "男性", "夕方6時と夜8時", "差"],
      ["CIC", "20代", "8:00から11:00まで", "合計"],
      ["今日", "総曲輪", "時刻は変えずに", "予測"],
      ["昨日", "北口", "19時台", "実測"],
      ["市民プラザ", "17時", "16時台", "平均"],
      ["過去4週", "中央通り", "30代", "人流"],
      ["南口", "朝8時から10時台まで", "累計"],
      ["富山駅", "平均", "トータル"],
      ["北口中央", "12時から", "14時台まで"],
    ];
    expect(cases.flat()).toHaveLength(45);
    for (const pieces of cases) {
      const text = "🚋" + pieces.join("の") + "を確認";
      const { words } = await candidates(text);
      for (const piece of pieces) {
        const start = text.indexOf(piece);
        expect(words.some((w: {start:number;end:number}) => w.start === start && w.end === start + piece.length), piece).toBe(true);
      }
    }
  }, 30000);

  it("applies the selected correction while keeping unrelated earlier conditions", async () => {
    const text = "6月6日の30代。17時、やっぱり13時台で。";
    const reply = await extract({ text }, {}, fixed);
    expect(selectedText(text, reply.picks, reply.purpose)).toBe("6月6日、30代、13時台");
    const metric = "平均で。やっぱりトータルで。";
    const selected = await extract({ text: metric }, {}, fixed);
    expect(selectedText(metric, selected.picks, selected.purpose)).toBe("合計");
  });
  it("rejects out-of-domain evidence and malformed confidence", () => {
    expect(() => checked([purpose], { purpose: { choice: "unknown" } })).toThrow();
    expect(() => checked([purpose], { purpose: { choice: "read.value", confidence: 1.1 } })).toThrow();
  });
  it("reviews the boundary once, constrains downstream choices, and holds if another stage is uncertain", async () => {
    const event: Record<string, unknown> = {};
    await extract(input, event, fixed);
    const first = event.first as Record<string, { choice: string; confidence: number }>;
    let reviews = 0;
    const decide = (_: unknown, qs: { name: string }[]) => Object.fromEntries(qs.map(({name}) =>
      [name, name === "sentence_time" ? { choice: "unavailable", confidence: .8 } : first[name]]));
    const review = () => { reviews++; return { sentence_time: "S1" }; };
    expect((await extract(input, {}, { ...fixed, decide, review })).picks[0].span).toBe("T8_12");
    expect(reviews).toBe(1);
    first.span_time.confidence = .8;
    expect(await extract(input, {}, { ...fixed, decide, review })).toEqual({ ask: true });
    expect(reviews).toBe(2);
    expect(await extract(input, {}, { ...fixed, decide })).toEqual({ ask: true });
  });
  it("observes low and missing confidence in all three batches without requesting review", async () => {
    type Answer = { choice: string; confidence: number | null };
    const baseline: Record<string, unknown> = {};
    await extract(input, baseline, fixed);
    const first = baseline.first as Record<string, Answer>;
    first.purpose.confidence = .1;
    first.sentence_time.confidence = null;
    first.span_time.confidence = .8;
    const event: Record<string, unknown> = {};
    const decide = (_: unknown, qs: { name: string }[]) =>
      Object.fromEntries(qs.map(({name}) => [name, first[name]]));
    const review = () => { throw Error("Decisions-only must not review"); };
    const selected = await extract(input, event, { ...fixed, decisionsOnly: true, decide, review });
    expect(selected.picks).toContainEqual({ field: "time", op: "SET", meaning: "hour", span: "T8_12" });
    expect(event.first).toEqual(first);
    expect(event.reviewed).toBeUndefined();
    expect(await extract(input, {}, { ...fixed, decide })).toEqual({ ask: true });
  });

  it("stops on contradictory choices and rejects invalid answers in Decisions-only mode", async () => {
    const baseline: Record<string, unknown> = {};
    await extract(input, baseline, fixed);
    const first = baseline.first as Record<string, { choice: string; confidence: number }>;
    const run = (key: string, choice: string) => extract(input, {}, {
      ...fixed, decisionsOnly: true,
      decide: (_: unknown, qs: { name: string }[]) => Object.fromEntries(qs.map(({name}) =>
        [name, name === key ? { choice, confidence: .99 } : first[name]])),
    });
    for (const [key, choice] of [
      ["sentence_time", "unavailable"], ["op_time", "UNKNOWN"],
      ["span_time", "unavailable"], ["meaning_time", "unavailable"],
    ]) {
      expect(await run(key, choice)).toEqual({ ask: true });
    }
    await expect(run("span_time", "T0_3")).rejects.toThrow("Out of domain");
  });
});

it("reserves failed attempts and refuses a second claim across worktrees", async () => {
  // @ts-expect-error Native JS budget helpers.
  const { ledger, claimHoldout } = await import("../tools/conversation-eval/guard.mjs");
  const account = ledger({ decide: .2 }, .3, { decide: 3 });
  account.reserve("decide");
  expect(() => account.reserve("decide")).toThrow();
  expect(account.usage()).toMatchObject({ reservedJPY: .2, exhausted: true, calls: { decide: 1 } });
  const dir = mkdtempSync(join(tmpdir(), "conversation-guard-"));
  try {
    claimHoldout(dir, "first");
    expect(() => claimHoldout(dir, "changed")).toThrow();
  } finally { rmSync(dir, { recursive: true }); }
});
