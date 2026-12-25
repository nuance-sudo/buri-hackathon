import { describe, expect, it, vi } from "vitest";
import { b3Choices, b3Request, chooseB3, type B3Request } from "../src/conversation/b3.js";

const first = { places: ["09"], date: "2026-12-24", hour: 11, age: null };
const second = { ...first, places: ["04"] };
const body: B3Request = { b3: true, phase: "submit", history: [first, second], text: "どっちが多い？" };

describe("B-3", () => {
  it("sends one question with the original candidate order and reads its letter", async () => {
    const decide = vi.fn(async () => ({ action: { choice: "B", confidence: 0.9 } }));
    expect(await chooseB3(body, decide)).toEqual({ id: "place:09" });
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith({
      history: ["マルート前 12月24日11時", "富山駅北口 12月24日11時"], text: "どっちが多い？",
    }, [{
      name: "action", type: "choice",
      instructions: "富山の人通り。履歴は古い順で末尾が現在。質問に合う操作を1つ選ぶ。対応できない場合は候補なし。",
      choices: [
        { value: "A", description: "富山駅北口の通過数を表示" },
        { value: "B", description: "マルート前と富山駅北口を比較" },
        { value: "C", description: "前日の通過数を表示" },
        { value: "D", description: "富山駅北口の12月23日と12月24日を比較" },
        { value: "E", description: "候補なし・対象不明のため確認" },
      ],
    }]);
  });

  it("keeps the newest single-axis comparisons, skips combined changes and stops at an attribute change", () => {
    const history = [
      { ...first, places: ["14"] }, { ...first, age: 0 },
      { ...first, date: "2026-12-23" }, { ...second, hour: 18 }, first, first,
      { ...second, hour: 5 }, second,
    ];
    expect(b3Choices(history).map(c => c.id)).toEqual([
      "keep", "hour:5", "place:09", "hour:18", "previous", "date:2026-12-23", "none",
    ]);
  });

  it("keeps both locations for a previous-day or age change", () => {
    const pair = { ...first, places: ["09", "04"] };
    expect(b3Choices([first, pair]).map(c => c.id)).toEqual(["keep", "previous", "age:30", "none"]);
    expect(b3Choices([{ ...pair, age: 3 }]).map(c => c.id)).toEqual(["keep", "previous", "none"]);
  });

  it("distinguishes years and uses calendar days across month boundaries", () => {
    expect(b3Choices([{ ...first, date: "2027-01-01" }])).toContainEqual({
      id: "date:2026-12-31", description: "マルート前の2026年12月31日と2027年1月1日を比較",
    });
    expect(b3Choices([{ ...first, date: "2024-03-01" }]).map(c => c.id)).toContain("date:2024-02-29");
  });

  it("rejects invalid requests before calling Decisions", async () => {
    const decide = vi.fn(async () => ({ action: { choice: "A", confidence: 1 } }));
    const invalid = [
      { ...body, phase: "preview" }, { ...body, choices: [] }, { ...body, history: [] },
      { ...body, history: Array(9).fill(first) }, { ...body, text: "  " }, { ...body, text: "a".repeat(161) },
      { ...body, text: "a\nb" }, { ...body, text: "<x>" },
      ...[{ date: "2026-02-29" }, { date: "1999-01-01" }, { date: "2100-01-01" },
        { places: ["01", "01"] }, { places: ["28"] }, { places: ["1"] }, { hour: 24 },
        { age: 10 }, { age: 0.5 }, { manual: true }].map(change => ({ ...body, history: [{ ...first, ...change }] })),
    ];
    expect(b3Request.safeParse(body).success).toBe(true);
    for (const request of invalid) {
      expect(b3Request.safeParse(request).success).toBe(false);
      await expect(chooseB3(request as B3Request, decide)).rejects.toThrow();
    }
    expect(decide).not.toHaveBeenCalled();
  });

  it("accepts an explicit clarification and rejects unknown, missing or non-string choices", async () => {
    const decide = vi.fn(async () => ({ action: { choice: "E", confidence: 0.2 } }));
    expect(await chooseB3(body, decide)).toEqual({ id: "none" });
    for (const choice of ["F", "place:09", null, undefined, 1]) {
      const invalid = vi.fn(async () => ({ action: { choice, confidence: 1 } }));
      await expect(chooseB3(body, invalid)).rejects.toThrow("Invalid B-3 choice");
      expect(invalid).toHaveBeenCalledTimes(1);
    }
  });
});
