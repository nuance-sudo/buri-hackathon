export type PendingChoice = {
  kind: "search" | "target" | "site" | "time" | "age" | "date" | "event";
  heading: string;
};

type ChoiceState = {
  hasSearchResults: boolean;
  needsTarget: boolean;
  slot: number;
  askTime: boolean;
  askAge: boolean;
  askDate: boolean;
};

export function describePendingChoice(s: ChoiceState): PendingChoice | null {
  if (s.hasSearchResults) return {kind:"search", heading:"候補を選択"};
  if (s.needsTarget) return {kind:"target", heading:"変更先を選択"};
  if (s.slot >= 0) return {kind:"site", heading:"地点を選択"};
  if (s.askDate) return {kind:"date", heading:"日付を選択"};
  if (s.askTime) return {kind:"time", heading:"時間帯を選択"};
  if (s.askAge) return {kind:"age", heading:"属性を選択"};
  return null;
}
