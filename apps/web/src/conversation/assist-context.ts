import { attributeLabels, type AnalysisContext, type AssistAnalysis } from "../../../../src/conversation/assist-analysis.js";
import { shiftDate } from "../../../../src/conversation/calendar.js";
import { selectedDays } from "./assist-calendar.js";
import { nameOf } from "./assist-draft.js";
import type { SharedSelection } from "./selection-state.js";

export type LastAnalysis = { operation: AssistAnalysis["operation"]; selection: SharedSelection };
const opposite = { max_gap:"min_gap", min_gap:"max_gap", peak:"low", low:"peak" } as const;
function scope(p: SharedSelection): AnalysisContext["selection"] {
  const hour = p.metric === "hour" && p.view !== "home";
  return {
    places: p.view === "home" || p.view === "rank" || p.all || p.areaIds ? [] : p.places.slice(0,2).map(nameOf),
    dates: selectedDays(p), from: hour ? p.hour : p.from, to: hour ? p.hour : p.to,
    attribute: p.age === null ? "全体" : attributeLabels[p.age],
  };
}

// Expand only complete elliptical questions. Never overwrite explicit new conditions.
export function analysisTurn(text: string, selection: SharedSelection, last?: LastAnalysis) {
  const context: AnalysisContext = { selection:scope(selection) };
  const result = { context, selection, text, expected: undefined as AssistAnalysis["operation"] | undefined };
  if (!last) return result;
  const {operation,selection:prior} = last;
  context.previous = { operation, scope:scope(prior) };
  if (operation !== "min_gap" && operation !== "max_gap" && operation !== "peak" && operation !== "low") return result;
  const q = text.normalize("NFKC").replace(/[\s、,。?!]/g,"");
  const attr = q.match(/^(女性|男性|[1-7]0代)(?:だけ|のみ)?(?:だと|なら|では|は)$/)?.[1];
  let next = operation;
  const reverse = {
    max_gap: /^(?:逆に)?(?:一番|最も)?(?:近い|差が小さい|差がない)(?:のは|時間は)$/,
    min_gap: /^(?:逆に)?(?:一番|最も)?(?:差が開く|差が大きい|離れる)(?:のは|時間は)$/,
    peak: /^(?:逆に)?(?:一番|最も)?(?:少ない|空いてる)(?:のは|時間は)$/,
    low: /^(?:逆に)?(?:一番|最も)?(?:多い|混んでる)(?:のは|時間は)$/,
  };
  if (reverse[operation].test(q)) {
    next = opposite[operation];
    context.followUp = "reverse";
  } else if (/^(?:先週|前週)(?:も|は)(?:同じ傾向|同じ|どう)?$/.test(q)) {
    context.followUp = "week";
    result.selection = {...prior,date:shiftDate(prior.date,-7),assistDates:prior.assistDates?.map(d=>shiftDate(d,-7))};
  } else if (attr) {
    context.followUp = "attribute";
  } else return result;
  if (context.followUp !== "week") result.selection = prior;
  const query = {min_gap:"差が最小なのは何時",max_gap:"差が最大なのは何時",peak:"一番多いのは何時",low:"一番少ないのは何時"};
  result.text = (attr ?? "") + query[next];
  result.expected = next;
  return result;
}
