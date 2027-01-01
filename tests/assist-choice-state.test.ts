import { expect, test } from "vitest";
import { describePendingChoice } from "../apps/web/src/conversation/assist-choice-state.js";

test("検索候補と変更先を空欄より優先し、確定した条件は再度求めない", () => {
  const state = {hasSearchResults:true, needsTarget:true, slot:1, askTime:true, askAge:true, askDate:true};
  expect(describePendingChoice(state)?.heading).toBe("候補を選択");
  state.hasSearchResults = false;
  expect(describePendingChoice(state)?.heading).toBe("変更先を選択");
  state.needsTarget = false;
  expect(describePendingChoice(state)?.heading).toBe("地点を選択");
  state.slot = -1;
  expect(describePendingChoice(state)?.heading).toBe("日付を選択");
  state.askDate = false;
  expect(describePendingChoice(state)?.heading).toBe("時間帯を選択");
  state.askTime = false;
  expect(describePendingChoice(state)?.heading).toBe("属性を選択");
  state.askAge = false;
  expect(describePendingChoice(state)).toBeNull();
});
