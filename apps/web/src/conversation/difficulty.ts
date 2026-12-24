import type { Purpose } from "../../../../src/conversation/contract.js";
import type { ConditionField } from "../../../../src/conversation/conditions.js";

type Reading = {
  purpose?: Purpose; issue?: string; notice?: string; pending?: string;
  multi?: boolean; eventQuery?: boolean; comparison?: unknown; fixedArea?: boolean;
  task: { view: string; areaIds?: string[] };
};
type Risk = { reason: string; required?: ConditionField; purpose?: Purpose };

// Only the submitted utterance and the first local interpretation are available.
// Unknown notices (including missing bounds and unavailable data) stay local.
export function difficulty(raw: string, r: Reading): Risk | undefined {
  if (r.pending || r.multi || r.eventQuery || r.comparison || r.fixedArea || r.task.areaIds ||
      ["weather", "tram", "map"].includes(r.task.view)) return;
  const q = raw.normalize("NFKC").replace(/\s/g, "");
  const clocks = q.match(/(?:午前|午後)?\d{1,2}(?:時|:00)|正午/g) ?? [];
  const edit = /訂正|やっぱ|やはり|じゃなく|ではなく|取り消|取消|間違|ごめん|本当は|正しくは|言い直|いや[、,]/.test(q);
  if (r.issue) {
    if (r.issue !== "notice") return;
    if (r.notice === "2つの時刻の差と、時間帯全体の集計のどちらですか？" &&
        clocks.length === 2 && (edit || /平均|合計|通算|累計/.test(q)))
      return { reason: "ambiguous-time", required: "time", purpose: "read.value" };
    if (r.notice === "実測か予測のどちらを表示しますか？" && (edit || /もういい|やめ|戻/.test(q)))
      return { reason: "conflicting-source", required: "forecast", purpose: "read.value" };
    return;
  }
  if (edit && clocks.length > 1)
    return { reason: "revised-time", required: "time" };
  if (edit && !/年代|\d+代|性別|男性|女性|平均|合計|トータル|\d+日/.test(q) &&
      /(?:じゃなく|ではなく|取り消して|に訂正).+/.test(q) && !clocks.length)
    return { reason: "revised-target", required: /予測|予想|実測|実績/.test(q) ? "forecast" : "place" };
  if (r.purpose === "rank.order" && /同じ|そのまま|維持/.test(q) && !/順位|上位|ランキング|一番|多い|少ない|最大|最小/.test(q))
    return { reason: "unexpected-ranking", purpose: "read.value" };
  if (r.purpose !== "read.value") return;
  if (/何が効|なぜ|どうして|理由|原因|要因/.test(q))
    return { reason: "missed-explanation", purpose: "explain.result" };
  if (/何件(?:増|減|伸|落|違)|開き|差分|増減|比べ|どれだけ変/.test(q))
    return { reason: "missed-comparison", purpose: "compare.difference" };
}
