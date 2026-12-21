import type { Selection } from "../../../../src/conversation/contract.js";

type Answer = {
  mode: string;
  issue?: string;
  comparison?: unknown;
  result: Pick<Selection, "view" | "areaIds">;
};

// A display-only instruction may reuse the active, already loaded hourly series.
// "総曲輪を表にして" and "14時のグラフ" still have to change the selection.
export function presentationFor(text: string, last?: Answer) {
  if (!last || last.issue || last.comparison || last.mode !== "component" ||
      last.result.areaIds?.length || !["chart", "when", "filter", "compare"].includes(last.result.view)) return;
  const match = /^(?:これを|それを|同じデータを)?(表|一覧表|グラフ)(?:にして|で(?:見せて|表示)?|に戻して|に切り替えて)?[?。!]*$/
    .exec(text.normalize("NFKC").replace(/\s/g, ""));
  if (match) return match[1] === "グラフ" ? "chart" : "table";
}
