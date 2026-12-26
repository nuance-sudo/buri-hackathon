import { useEffect, useState } from "react";
import type { AssistAnalysis } from "../../../../src/conversation/assist-analysis.js";
import { computeAssist, AssistComputeError, type AssistComputation } from "./assist-compute.js";
import type { SharedSelection } from "./selection-state.js";
import type { DemoData } from "./snapshot.js";

type Props = { data: DemoData; context: SharedSelection; text: string; plan: AssistAnalysis };

export function AssistInsight({data,context,text,plan}: Props) {
  const [result,setResult] = useState<AssistComputation | string>();
  const informational = plan.operation === "clarify" || plan.operation === "unsupported";
  useEffect(() => {
    if (informational) return;
    const ctrl = new AbortController();
    setResult(undefined);
    computeAssist(data,context,text,plan,ctrl.signal).then(value=>{
      if (!ctrl.signal.aborted) setResult(value);
    }, error=>{
      if (!ctrl.signal.aborted) setResult(error instanceof AssistComputeError
        ? error.message : "実測データを読み込めませんでした。条件を確認して、もう一度お試しください。");
    });
    return () => ctrl.abort();
  },[data,context,text,plan,informational]);
  if (informational || typeof result === "string")
    return <p className="as-warn" role="status">{informational ? plan.text : String(result)}</p>;
  if (!result) return <p role="status">選んだ条件で通過数を集計しています…</p>;
  return <div className="as-insight" aria-label="追加分析の結果" role="region">
    <div role="status">
      <strong>{result.summary}</strong>
      <p>{plan.text}</p>
      <small>{result.scope}</small>
    </div>
    {result.note && <p className="as-note">{result.note}</p>}
    {result.rows.length > 0 && <Breakdown plan={plan} rows={result.rows}/>}
  </div>;
}

function Breakdown({plan,rows}: {plan:AssistAnalysis; rows:AssistComputation["rows"]}) {
  const [view,setView] = useState(plan.view);
  const [all,expand] = useState(false);
  const week = plan.operation === "week_gain";
  const gap = plan.operation === "min_gap" || plan.operation === "max_gap";
  const measure = week ? "前週との差" : gap ? "地点間の差" : "延べ通過数";
  const detail = week ? "前週 → 今回" : "地点別の通過数";
  const initial = view === "bars" && (week || gap) ? 3 : 5;
  const shown = all ? rows : rows.slice(0,initial);
  const max = Math.max(1,...rows.map(r=>Math.abs(r.value)));
  const value = (n:number) => (week && n > 0 ? "+" : "") + n.toLocaleString("ja-JP") + "件";
  return <>
    <div className="as-insight-head">
      <b>{measure}</b>
      <div role="group" aria-label="内訳の表示">
        <button type="button" aria-pressed={view==="bars"} onClick={()=>setView("bars")}>グラフ</button>
        <button type="button" aria-pressed={view==="table"} onClick={()=>setView("table")}>表</button>
      </div>
    </div>
    {view === "bars" ? <ol aria-label={measure}>
      {shown.map(row=><li key={row.label}>
        <span>{row.label}{row.detail && <small>{row.detail}</small>}</span>
        <span aria-hidden="true" className="as-insight-track"><i data-negative={row.value<0}
          style={{width:Math.abs(row.value)/max*100+"%"}}/></span>
        <b>{value(row.value)}</b>
      </li>)}
    </ol> : <table aria-label={measure}>
      <thead><tr><th scope="col">{gap ? "時間帯" : "対象"}</th>
        {(gap||week) && <th scope="col">{detail}</th>}<th scope="col">{measure}</th></tr></thead>
      <tbody>{shown.map(row=><tr key={row.label}><th scope="row">{row.label}</th>
        {(gap||week) && <td>{row.detail}</td>}<td>{value(row.value)}</td></tr>)}</tbody>
    </table>}
    {rows.length > initial && <button type="button" aria-expanded={all} onClick={()=>expand(!all)}>
      {all ? "最初の"+initial+"件に戻す" : "全"+rows.length+"件を表示"}
    </button>}
  </>;
}
