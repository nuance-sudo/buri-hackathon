import { describe, expect, it, vi } from "vitest";
import { b3Sites } from "../src/conversation/b3.js";
import { b45Choices, b45Question, b45Request, chooseB45, type B45Request } from "../src/conversation/b45.js";
import { decisionBody, directLimits } from "../src/conversation/direct/request-size.mjs";

const first = { places: ["21"], date: "2024-03-01", hour: 15, age: null };
const second = { ...first, places: ["26"] };
const start = { ...first, places: [] };
const body: B45Request = { b45: true, phase: "submit", today: "2024-03-02",
  text: "人出の差はどれほどですか", history: [first, second] };
const ids = (patch: Partial<B45Request>) => b45Choices({ ...body, ...patch }).map(c => c.id);

describe("B-4/B-5 shared action menu", () => {
  it("offers every named camera on first use but never silently fills the initial pins", () => {
    for (const [index, name] of b3Sites.entries())
      expect(ids({ history: [start], text: name + "の様子は？" }))
        .toContain("show:" + String(index + 1).padStart(2, "0"));
    const unknown = ids({ history: [start], text: "どのくらい通るの" });
    expect(unknown).toEqual(["ask:north", "ask:place", "reason", "event", "standard", "none"]);
    expect(ids({ history: [start], text: "北陸銀行とCICビルの人出を比べたい" })).toContain("pair:21:12");
    expect(ids({ history: [start], text: "ＣＩＣビルと北陸銀行で" })).toContain("pair:12:21");
    expect(ids({ history: [start], text: "富山駅北口の東と市民プラザ" })).toContain("pair:05:14");
    expect(ids({ history: [start], text: "ｱｰﾊﾞﾝとシックを並べて" })).toContain("pair:02:12");
    expect(ids({ history: [start], text: "地下道南口と南口は？" })).toContain("pair:08:09");
    expect(ids({ history: [start], text: "富山駅の北の方の人出" })).toEqual(unknown);
  });

  it("retains comparisons, changes either partner and distinguishes day and hour axes", () => {
    const pair = { ...first, places: ["21", "26"] };
    const third = { ...first, places: ["14"] };
    expect(ids({ history: [first, third, second, pair] })).toEqual(expect.arrayContaining([
      "pair:14:26", "pair:21:14", "previous", "today", "age:0", "age:9", "age:all", "ask:age", "ask:partner",
    ]));
    expect(ids({ history: [first] })).toContain("date:2024-02-29");
    expect(ids({ history: [{ ...first, hour: 9 }, first] })).toContain("hour:9");
    for (const change of [{ compareDate: "2024-02-22" }, { compareHour: 11 }]) {
      const history = [{ ...first, ...change }];
      expect(ids({ history, text: "同じ条件で千石町通り、18時台に移動したい" }))
        .toEqual(expect.arrayContaining(["repeat:26", "show:26", "time:18", "hour:18"]));
    }
    expect(ids({ history: [{ ...first, forecast: true }] }).some(id => id.includes("age"))).toBe(false);
  });

  it("accepts only bounded state, with no client prompts, answers or conflicting comparisons", async () => {
    const decide = vi.fn();
    for (const change of [
      { phase: "preview" }, { reverse: true }, { history: [] }, { history: [start, second] },
      { history: Array(9).fill(first) }, { text: "  " }, { text: "a".repeat(601) }, { choices: [] },
      { pending: "show:14" }, { today: "2024-02-31" }, { text: "<x>" },
      ...[{ places: ["28"] }, { places: ["11", "11"] }, { date: "1999-11-11" }, { hour: 24 },
        { compareDate: first.date }, { compareHour: first.hour }, { compareHour: 10, compareDate: "2024-02-29" },
        { places: ["11", "26"], compareHour: 12 }, { age: 10 }, { age: 3, forecast: true },
        { forecast: true, compareHour: 10 }, { answer: "x" }].map(value => ({ history: [{ ...first, ...value }] })),
    ]) {
      const request = { ...body, ...change } as B45Request;
      expect(b45Request.safeParse(request).success).toBe(false);
      await expect(chooseB45(request, decide)).rejects.toThrow();
    }
    expect(decide).not.toHaveBeenCalled();
  });

  it("identifies unresolved locations without exposing earlier questions", () => {
    const north = { ...body, text: "中央のカメラです", pending: "ask:north" as const };
    expect(ids(north)).toEqual(expect.arrayContaining(["show:03", "show:04", "show:05"]));
    expect(b45Question(north).input).toEqual({
      history: expect.any(Array), text: north.text, today: body.today, pending: expect.stringContaining("北口"),
    });
    expect(ids({ history: [start], pending: "ask:place", text: "そうがわで" }).filter(id => id.startsWith("show:")))
      .toEqual(["show:17"]);
  });

  it("makes a single choice for each valid message and resolves only the supplied action letters", async () => {
    for (const patch of [
      { history: [start], text: "千石町通りを調べたい" }, { text: "その差の背景を考えて" },
      { text: "これまでの状況は？" }, { text: "昼食にすすめたい店は？" }, { text: "前の営業日の値は？" },
    ]) {
      const request = { ...body, ...patch };
      const { input, question } = b45Question(request);
      const decide = vi.fn(async () => ({ action: { choice: "A" } }));
      expect(await chooseB45(request, decide)).toEqual({ id: b45Choices(request)[0].id });
      expect(decide).toHaveBeenCalledExactlyOnceWith(input, [question]);
    }
    for (const choice of [undefined, null, "pair:21:26", "ZZ", 1]) {
      const decide = vi.fn(async () => ({ action: { choice } }));
      await expect(chooseB45(body, decide)).rejects.toThrow("Invalid B-4/B-5 choice");
      expect(decide).toHaveBeenCalledOnce();
    }
  });

  it("relabels reversed choices and stays below request limits even with all sites", async () => {
    const request = { ...body, text: b3Sites.join("、"), history: [{ ...first, compareHour: 10 }] };
    const menu = b45Choices(request);
    const { input, question } = b45Question(request, true);
    expect(menu.length).toBeGreaterThan(26);
    expect(menu.length).toBeLessThanOrEqual(directLimits.choices);
    expect(new Set(menu.map(c => c.id)).size).toBe(menu.length);
    expect(new Set(question.choices.map(c => c.value)).size).toBe(menu.length);
    expect(question.choices.map(c => c.description)).toEqual(menu.map(c => c.description).reverse());
    expect(Buffer.byteLength(decisionBody(input, [question]))).toBeLessThanOrEqual(directLimits.bytes);
    const decide = vi.fn(async () => ({ action: { choice: "A" } }));
    expect(await chooseB45(request, decide, true)).toEqual({ id: "none" });
    expect(decide).toHaveBeenCalledExactlyOnceWith(input, [question]);
  });
});
