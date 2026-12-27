import { afterWorkPeak, type AssistAnalysis } from "../../../../src/conversation/assist-analysis.js";
import type { LastAnalysis } from "./assist-context.js";
import { shiftDate } from "../../../../src/conversation/calendar.js";
import { smallNumber } from "../../../../src/conversation/time.js";
import { selectedDays, validateDays } from "./assist-calendar.js";
import { interpretDraft, nameOf } from "./assist-draft.js";
import { activeTerms } from "./edits.js";
import { readTools } from "./read-tools.js";
import type { SharedSelection } from "./selection-state.js";
import { labels, type DemoData } from "./snapshot.js";

export class AssistComputeError extends Error {}
export type AssistComputation = {
  memory?: LastAnalysis;
  explanation?: string;
  summary: string;
  scope: string;
  rows: { label: string; value: number; detail?: string }[];
  note?: string;
  routes: string[];
  comparisonDates: string[];
};

const count = (n: number) => n.toLocaleString("ja-JP") + "件";
const clarify = "集計の条件を確認できません。地点や時間帯、比べたい内容を指定してください。";

export function breakdownFormat({ operation, view }: AssistAnalysis) {
  const week = operation === "week_gain";
  const gap = operation === "min_gap" || operation === "max_gap";
  return {
    week, gap,
    measure: week ? "前週との差" : gap ? "地点間の差" : "延べ通過数",
    initial: view === "bars" && (week || gap) ? 3 : 5,
    value: (n: number) => (week && n > 0 ? "+" : "") + count(n),
  };
}

export function displayedAnalysis(plan: AssistAnalysis, result: AssistComputation | string) {
  const routes = ["operation:" + plan.operation, "view:" + plan.view];
  if (typeof result === "string") {
    if (plan.operation !== "clarify" && plan.operation !== "unsupported") routes.push("status:error");
    return { answer: result, routes };
  }
  const { measure, initial, value } = breakdownFormat(plan);
  const lines = [result.summary, result.scope];
  if (result.explanation) lines.push(result.explanation);
  if (result.note) lines.push(result.note);
  if (result.rows.length) {
    lines.push(measure);
    for (const row of result.rows.slice(0, initial)) {
      lines.push([row.label, row.detail, value(row.value)].filter(Boolean).join(" "));
    }
  }
  return { answer: lines.join("\n"), routes: [...routes, ...result.routes], comparisonDates: result.comparisonDates };
}

// Never use a number provided only by the model as the user's threshold.
function thresholdIn(q: string, threshold: number | null) {
  const matches = [...q.matchAll(/(?<![\d,.万千百十一二三四五六七八九])([\d一二三四五六七八九]?千|\d{1,3}(?:,\d{3})+|\d+)(?:件|人)(以上|を?超|より多|を?上回)/g)];
  if (matches.length !== 1 || threshold === null) throw new AssistComputeError("通過数の条件を「1,000件を超える」のように指定してください。");
  const [,raw,comparison] = matches[0];
  const n = raw.endsWith("千") ? smallNumber(raw.slice(0,-1) || "1") * 1000 : Number(raw.replaceAll(",",""));
  if (threshold !== n) throw new AssistComputeError("指定した件数を確認できません。数字で再入力してください。");
  return comparison === "以上"
    ? {min:n,label:count(n)+"以上の地点"}
    : {min:n+1,label:count(n)+"を超えた地点"};
}

// The provider suggests an operation. Bind every operand to the actual input,
// committed selection and versioned snapshot. Never mutate the map selection.
export async function computeAssist(data: DemoData, context: SharedSelection, text: string,
  analysis: AssistAnalysis, signal: AbortSignal, expected?: AssistAnalysis["operation"]): Promise<AssistComputation> {
  signal.throwIfAborted();
  const {operation:op,threshold} = analysis;
  if (expected && expected !== op) throw new AssistComputeError(clarify);
  const gap = op === "min_gap" || op === "max_gap";
  const hourly = gap || op === "peak" || op === "low";
  const week = op === "week_gain";
  const minimum = op === "min_gap" || op === "low";
  const q = activeTerms(text.normalize("NFKC").trim());
  const commute = op === "peak" && afterWorkPeak(q);
  // A one-hour visit is a duration. Preserve the named window ("夕方に1時間だけ").
  const query = hourly ? q.replace(/(?<![\d十])[1一]時間(?:だけ|のみ)/g,"") : q;
  const draft = interpretDraft(query,context,data.sites,data.calendar);
  const {plan,weeklyComparison} = draft;
  if (week && context.view === "home" && !draft.timeGiven) plan.metric = "sum";
  if (draft.nonDateIssue || (draft.issue && !weeklyComparison)) throw new AssistComputeError(draft.issue);
  if (draft.askTime || draft.review === "time" || (!commute && !draft.timeGiven && /退勤|仕事帰り|帰宅|ラッシュ|仕事を上が/.test(q))) throw new AssistComputeError("集計したい時間帯を指定してください。");
  if (draft.askAge) throw new AssistComputeError("推定年代か性別を1つ指定してください。");
  if (draft.review === "unsupported" || plan.forecast || /実人数|重複を除|食べた人/.test(q))
    throw new AssistComputeError("追加集計は実測の延べ通過数が対象です。");
  if (draft.incomplete || draft.comparePrior || op === "clarify" || op === "unsupported" ||
      weeklyComparison !== week || plan.metric === "mean" || /平均|増加率|減少率|何割|%|パーセント|何倍/.test(q) ||
      (op !== "above" && !week && (threshold !== null || /(?:件|人)(?:以上|以下|を?超|未満)/.test(q)))) throw new AssistComputeError(clarify);

  const contrast = /差|開き|開い|拮抗|近[いか]|同じくらい/.test(q);
  const lower = /最小|最少|小さ|少な|空[いくき]|近[いか]|すい[てた]|拮抗|同じくらい/.test(q);
  if ((!week && contrast !== gap) || (hourly && lower !== minimum) ||
      (hourly && !/何時|いつ|ピーク|時刻|時間帯|1時間|一時間|時間枠/.test(q)) ||
      (week && !/増え|増加|伸び|増減/.test(q)) ||
      (op === "rank" && (lower || /何時|いつ|ピーク/.test(q)))) throw new AssistComputeError(clarify);
  const cutoff = op === "above" || (week && (threshold !== null || /(?:件|人)(?:以上|以下|を?超|未満|より多|を?上回)/.test(q))) ? thresholdIn(q.replace(/\s/g,""),threshold) : undefined;
  const days = selectedDays(plan);
  if (!hourly && days.length !== 1) throw new AssistComputeError("地点ごとの集計は基準日を1日指定してください。");
  const prior = shiftDate(plan.date,-7);
  const dates = week ? [prior,plan.date] : days;
  const issue = validateDays(dates,data.calendar);
  if (issue) throw new AssistComputeError(issue);

  // A district ranking covers its complete camera pool, not just name suggestions.
  const named = draft.named ? draft.groups.slice(-draft.named) : [];
  const explicit = named.flat();
  const active = context.view !== "home" && context.view !== "rank" && !context.areaIds && !context.all && !context.slots;
  let sites = draft.named ? explicit : active ? context.places : [];
  let area = "";
  const stationPool = commute && /富山駅周辺|富山駅前/.test(q) && explicit.length !== 1;
  const total = stationPool || (commute && !draft.named && context.view === "home");
  if (total) {
    sites = stationPool ? data.sites.filter(s=>s.areaId==="1") : data.sites;
  } else if (!hourly) {
    const station = /富山駅|とやまえき|駅前/.test(q);
    const downtown = /総曲輪|そうがわ|西町/.test(q);
    if ((station && downtown) || draft.named > 1 || explicit.length === 1 || /北口|南口/.test(q))
      throw new AssistComputeError(clarify);
    const district = station ? "1" : downtown ? "2" : null;
    if (!district && (!/全域|全地点|市内全体|どこ|増えた場所|全観測地点/.test(q) || /周辺|地域|エリア/.test(q)))
      throw new AssistComputeError(clarify);
    area = station ? "富山駅周辺" : downtown ? "総曲輪・西町" : "全地点";
    sites = data.sites.filter(site => !district || site.areaId === district);
  } else if (named.some(group => group.length !== 1) || sites.length > 2 ||
      (gap && sites.length !== 2) || (op === "low" && sites.length !== 1) ||
      new Set(sites.map(s=>s.locationId)).size !== sites.length) {
    throw new AssistComputeError(gap ? "差を調べる2地点を指定してください。" : "比較する観測地点を指定してください。");
  }
  if (!sites.length) throw new AssistComputeError("対象の観測地点を指定してください。");
  await data.ensureMeasurements(dates,signal);
  signal.throwIfAborted();

  const rows: AssistComputation["rows"] = [];
  if (expected) { plan.from = context.from; plan.to = context.to; }
  const single = plan.metric === "hour" && (!hourly || draft.timeGiven);
  const approximate = commute && draft.inheritedTime;
  const from = approximate ? 17 : single ? plan.hour : plan.from;
  const to = approximate ? 20 : single ? plan.hour : plan.to;
  const {read} = readTools(data);
  // Compare the same cameras at every hour. Missing readings are not zero.
  if (total) {
    const poolSize = sites.length;
    sites = sites.filter(site => days.every(date => {
      for (let h=from; h<=to; h++) if (read({...plan,date},site,h) === null) return false;
      return true;
    }));
    if (!sites.length) throw new AssistComputeError("全時間帯がそろう地点がありません。");
    area = (stationPool ? "富山駅周辺" : "全域")+"の合計（実測がそろう"+sites.length+"/"+poolSize+"地点）";
  }
  let skipped = 0;
  if (hourly) {
    for (const date of days) {
      for (let h=from; h<=to; h++) {
        const when = (days.length > 1 ? date.slice(5).replace("-","/")+" " : "") + h + "時台";
        const values = sites.map(site=>read({...plan,date},site,h));
        if (total) {
          if (values.some(n=>n===null)) throw new AssistComputeError("実測値が不足しています。");
          rows.push({label:when,value:values.reduce<number>((sum,n)=>sum+n!,0)});
        } else if (gap) {
          const [a,b] = values;
          if (a === null || b === null) { skipped++; continue; }
          rows.push({label:when,value:Math.abs(a-b),detail:count(a)+" / "+count(b)});
        } else {
          values.forEach((value,i)=>{
            if (value === null) { skipped++; return; }
            rows.push({label:nameOf(sites[i])+" "+when,value});
          });
        }
      }
    }
  } else {
    for (const site of sites) {
      const now = read(plan,site);
      const before = week ? read({...plan,date:prior},site) : 0;
      if (now === null || before === null) { skipped++; continue; }
      if (cutoff && now-before < cutoff.min) continue;
      rows.push({label:nameOf(site),value:now-before,...(week && {detail:count(before)+" → "+count(now)})});
    }
  }
  if (!rows.length && (cutoff === undefined || skipped === sites.length))
    throw new AssistComputeError("この条件で比較できる実測値がありません。");
  rows.sort((a,b)=>minimum ? a.value-b.value : b.value-a.value);
  const best = rows[0];
  const ties = best ? rows.filter(r=>r.value === best.value).length : 0;
  let summary: string;
  if (cutoff) summary = (week ? "前週からの増加が" : "") + cutoff.label+"は"+rows.length+"か所です。";
  else if (week) summary = best.value > 0
    ? best.label+"で最も増え、前週より"+count(best.value)+"多くなりました。"
    : "前週より増えた地点はありません。";
  else if (gap) summary = best.value === 0
    ? best.label+"は両地点の通過数が同じで、差は0件です。"
    : "差が最も"+(minimum?"小さい":"大きい")+"のは"+best.label+"で、差は"+count(best.value)+"です。";
  else summary = "延べ通過数が最も"+(minimum?"少ない":"多い")+"のは"+best.label+"で、"+count(best.value)+"です。";
  const time = from===to ? from+"時台" : from+"〜"+to+"時台";
  const scope = [area || sites.map(nameOf).join(" / "),dates.join(week?" → ":"・"),time,
    plan.age === null ? "全体" : "推定"+labels[plan.age]].join(" · ");
  const note = [commute ? (approximate ? "仕事帰りを仮に17〜20時台としました。" : "") +
    "通行の目的は判別できないため、延べ通過数を目安にしています。" : "", skipped ? "欠測を含む"+skipped+(hourly?"枠":"地点")+"を除いています。" : "",
    ties>1 && cutoff===undefined && (!week || best.value>0) ? "同じ値が"+ties+(hourly?"枠":"地点")+"あります。" : ""].join("");
  // Each route holds at most 80 characters, including the prefix and separators.
  const ids = sites.map(site => site.locationId);
  const routes = ["from:" + from, "to:" + to, "places:" + ids.slice(0,24).join(".")];
  if (ids.length > 24) routes.push("places2:" + ids.slice(24).join("."));
  routes.push("age:" + (plan.age ?? "none"));
  if (cutoff) routes.push("threshold:" + threshold, "minimum:" + cutoff.min);
  const memory: LastAnalysis | undefined = hourly && !total ? {
    operation:op, selection:{...plan,from,to,metric:"sum",places:sites,view:sites.length===2?"compare":"chart"},
  } : undefined;
  const explanation = gap && best?.detail
    ? best.detail.split(" / ").map((n,i)=>nameOf(sites[i])+"は"+n).join("、")+"でした。"
    : undefined;
  return {memory,explanation,summary,scope,rows,note:note || undefined,routes,comparisonDates:dates};
}
