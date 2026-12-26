import { useEffect, useState } from "react";
import { shiftDate, type Calendar } from "../../../../src/conversation/calendar.js";
import { labels, type DemoData } from "./snapshot.js";
import { readTools } from "./read-tools.js";
import type { SharedSelection as Plan } from "./selection-state.js";
import { maxDays, onDay, selectedDays } from "./assist-calendar.js";
import { nameOf } from "./assist-draft.js";

export type Picker = "age" | "date";
const short = (d:string) => d.slice(5).replace("-","/");
export function dateTitle(p:Plan) {
  const count = selectedDays(p).length;
  return p.date.replaceAll("-","/") + (count > 1 ? " · " + count + "日" : p.forecast ? " 予測" : " 実測");
}

type Props = {
  p: Plan; calendar: Calendar; picker: Picker;
  change(next: Plan): void; close(): void;
};

export function AssistFilters({p,calendar,picker,change,close}:Props) {
  const yearMonth = p.date.slice(0,7);
  const [month, setMonth] = useState(yearMonth);
  const dates = selectedDays(p);
  const [manualMulti,setMultiple] = useState(false);
  const multiple = !p.forecast && (manualMulti || dates.length > 1);
  useEffect(() => setMonth(yearMonth),[yearMonth]);
  useEffect(() => { if (p.forecast) setMultiple(false); }, [p.forecast]);
  const first = month + "-01";
  const offset = (new Date(first+"T00:00:00Z").getUTCDay()+6)%7;
  const cells = Array.from({length:31}, (_,i) => shiftDate(first,i)).filter(d => d.startsWith(month));
  const last = cells.at(-1)!;
  const age = picker === "age";
  const key = (d: string) => d.slice(0,7);
  const available = [...calendar.observed,...calendar.predicted];
  function pick(d:string) {
    if (!multiple) return change(onDay(p,d,[d],!calendar.observed.has(d)));
    setMultiple(true);
    const next = dates.includes(d) ? dates.filter(v => v !== d) : [...dates,d].sort();
    if (next.length && next.length <= maxDays) change(onDay(p,next.includes(p.date) ? p.date : next[0],next));
  }
  return <div className="as-picker" role="group" aria-label={age ? "年代と性別" : "日付の選択"}>
    <div className="lp-row">
      {age ? <b>年代・性別を選ぶ</b> : <>
        <button aria-label="前の月" disabled={!available.some(d=>d<first)} onClick={()=>setMonth(key(shiftDate(first,-1)))}>‹</button>
        <b>{month.replace("-","年")}月</b>
        <button aria-label="次の月" disabled={!available.some(d=>d>last)} onClick={()=>setMonth(key(shiftDate(last,1)))}>›</button>
        <button title="複数選択を解除すると地図の日付だけを残します" aria-pressed={multiple} disabled={p.forecast} onClick={()=>{
          if (multiple && dates.length > 1) change(onDay(p,p.date,[p.date]));
          setMultiple(!multiple);
        }}>{multiple ? "複数選択 "+dates.length+"/7" : "複数選択"}</button>
      </>}
      <button aria-label="選択欄を閉じる" onClick={close}>×</button>
    </div>
    {age ? <div className="as-ages">
      {["全体",...labels].map((label,i)=>{
        const value = i === 0 ? null : i-1;
        return <button key={label} aria-pressed={p.age === value} disabled={!!p.forecast && i > 0}
          onClick={()=>change({...p,age:value})}>{label}</button>;
      })}
    </div> : <div className="as-month">
      {Array.from("月火水木金土日",d=><small key={d}>{d}</small>)}
      {cells.map((d,i)=>{
        const predicted = !calendar.observed.has(d) && calendar.predicted.has(d);
        const chosen = dates.includes(d);
        return <button key={d} style={i === 0 ? {gridColumnStart:offset+1} : undefined}
          disabled={(!calendar.observed.has(d) && (!predicted || multiple)) ||
            (multiple && (chosen ? dates.length === 1 : dates.length >= maxDays))}
          aria-label={d+(predicted?" 予測":"")} aria-pressed={chosen}
          data-focus={p.date===d} onClick={()=>pick(d)}>{i+1}{predicted && <sup>予</sup>}</button>;
      })}
    </div>}
  </div>;
}

export function DailyReadings({data,p,change}:{data:DemoData;p:Plan;change(next:Plan):void}) {
  const dates = selectedDays(p);
  if (dates.length < 2) return null;
  const {read} = readTools(data);
  return <section className="as-daily" aria-label="日別の延べ通過数">
    <div className="lp-row"><b>日別の比較</b><small>日付を選ぶと地図を切り替え</small></div>
    <div><small>地図の日付</small>{p.places.map(site=><small key={site.locationId}>{nameOf(site)}</small>)}</div>
    {dates.map(d=>{
      const row = onDay(p,d,dates);
      return <button key={d} aria-pressed={p.date===d} onClick={()=>change(row)}>
        <span>{short(d)}（{"日月火水木金土"[new Date(d+"T00:00:00Z").getUTCDay()]}）</span>
        {p.places.map(site=>{
          const n = read(row,site);
          return <b key={site.locationId}>{n == null ? "欠測" : n.toLocaleString("ja-JP")+(p.metric==="mean"?"件/時":"件")}</b>;
        })}
      </button>;
    })}
  </section>;
}
