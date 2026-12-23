import { expect, it } from "vitest";
// @ts-expect-error The simulator's browser adapter is a native Node module.
import { observation, styles } from "../tools/conversation-scenarios/actor.mjs";

it("provides distinct communication and exploration preferences", () => {
  expect(Object.keys(styles)).toEqual(["conversation", "ui", "mixed", "beginner", "explore"]);
  expect(new Set(Object.values(styles)).size).toBe(5);
  expect(styles.conversation).toContain("自分の言葉で質問");
  expect(styles.conversation).toContain("最初は会話欄");
  expect(styles.ui).toContain("地図、カード、グラフ");
  expect(styles.mixed).toContain("併用");
  expect(styles.beginner).toContain("初めて");
  expect(styles.explore).toContain("新たな疑問");
});

it("preserves the old observation contract and passes only optional operation feedback", () => {
  const role = styles.conversation;
  const goal = "昨日の通過数を知りたい";
  const screen = {
    text: "表示",
    controls: [{ id: 1, kind: "fill", label: "日付", value: "2026-06-13" }],
    expected: "採点の正解",
    nextGoal: "次の目的",
  };
  const visible = { text: screen.text, controls: screen.controls };
  expect(observation(role, goal, screen, 10)).toEqual({ role, goal, screen: visible, remaining: 10 });
  expect(observation(role, goal, screen, 9, "直前の操作は失敗しました")).toEqual({
    role, goal, screen: visible, remaining: 9, feedback: "直前の操作は失敗しました",
  });
  expect(observation(role, "新しい目的", screen, 8)).toEqual({
    role, goal: "新しい目的", screen: visible, remaining: 8,
  });
});
