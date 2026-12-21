import { firstObservationHour } from "../../../../src/conversation/time.js";

// A blank value is an unfinished edit, not a request for zero. Accept Japanese
// full-width digits, but never coerce other text or a scientific notation.
export function readPercentage(input: string): number | null {
  const text = input.normalize("NFKC").trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
  const ratio = Number(text);
  return ratio >= 0 && ratio <= 100 ? ratio : null;
}

export interface PendingChoice {
  clarify?: string;
  task: { date: string; from: number; to: number };
  pendingSlots?: number[];
}

export type Resolution = "share" | "rate" | "week" | "top" | "all" | "sum" | "mean" | number;

// These tokens are local actions, never component definitions from a model.
// A missing bound is inclusive, just as the hour labels on the map are.
export function clarificationChoices({ clarify, task, pendingSlots }: PendingChoice): [Resolution, string][] {
  switch (clarify) {
    case "intent": return [["share", "当日の通過数に割合を掛ける"], ["rate", "増減率"]];
    case "least": return [["top", "表示中の上位5地点"], ["all", "全対象地点"]];
    case "aggregation": return [["sum", "合計"], ["mean", "1時間あたり"]];
    case "rate": return [["week", "前週と比較"]];
    case "attribute": return [["all", "全体で見る"]];
    case "hour":
    case "start":
    case "end": {
      const first = firstObservationHour(task.date);
      const from = clarify === "end" ? task.from : first;
      const to = clarify === "start" ? task.to : 23;
      const hours = clarify === "hour" && pendingSlots
        ? pendingSlots
        : Array.from({ length: 24 - first }, (_, i) => first + i);
      return hours.filter(h => Number.isInteger(h) && h >= first && h >= from && h <= to && h <= 23)
        .map(h => [h, h + "時台"]);
    }
    default: return [];
  }
}
