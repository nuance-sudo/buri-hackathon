import { expect, it } from "vitest";
// @ts-expect-error Native ESM offline evaluation helper.
import { gate, requests, selected } from "../tools/conversation-eval/dialogue/dispatch.mjs";

it("keeps a direct read local and includes only completed history in Decisions inputs", () => {
  const say = (id: string, text: string) => ({ id, input: { type: "say", text }, expected: "hidden" });
  const data = [{ turns: [say("a", "今日の地下道"), say("b", "最初の状態に戻して"), say("c", "この差はなぜ？")] }];
  const rows = ["a", "b", "c"].map(id => ({ id, actual: { action: id }, before: { id } }));
  const batch = requests(data, rows);
  expect(batch).toHaveLength(2);
  expect(batch[0].input).toEqual({ text: "最初の状態に戻して", base: { id: "b" },
    history: [{ input: data[0]!.turns[0]!.input, result: { action: "a" } }] });
  expect(batch[1].input.history).toHaveLength(2);
  expect(gate("両日の8時台だけ", undefined, rows)).toBe("context");
  expect(gate("この差の理由は", undefined, rows)).toBe("analysis");
  expect(gate("一昨日", "existing-risk", [])).toBe("existing-risk");
  expect(() => requests(data, rows.slice(1))).toThrow();
});

it("rejects unknown or missing decisions", () => {
  expect(selected({ route: { choice: "reuse" } })).toBe("reuse");
  expect(() => selected({ route: { choice: "change_map" } })).toThrow();
  expect(() => selected({})).toThrow();
});
