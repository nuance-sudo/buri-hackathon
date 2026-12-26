import { useEffect, useState } from "react";
import { shiftDate, type Calendar } from "../../../../src/conversation/calendar.js";
import { compareValues } from "../../../../src/conversation/operations.js";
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
    if (!multiple) {
      change(onDay(p,d,[d],!calendar.observed.has(d)));
      close();
      return;
    }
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
      {!age && multiple ? <button className="as-done" onClick={close}>完了</button>
        : <button aria-label="選択欄を閉じる" onClick={close}>×</button>}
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
  const unit = p.metric==="mean" ? "件/時" : "件";
  const adjacent = dates.length===2 && shiftDate(dates[0],1)===dates[1];
  const values = dates.map(d => {
    const row = onDay(p,d,dates);
    return p.places.map(site=>read(row,site));
  });
  const gaps = values.map(([a,b])=>a==null || b==null ? null : Math.abs(a-b));
  const gapChange = adjacent && gaps[0]!=null && gaps[1]!=null
    ? Math.round((gaps[1]-gaps[0])*10)/10 : null;
  const changes = adjacent ? values[1].map((n,i)=>compareValues(values[0][i],n)) : [];
  return <section className="as-daily" aria-label="日別の延べ通過数">
    <div className="lp-row"><b>{adjacent ? "前日との比較" : "日別の比較"}</b><small>日付を選ぶと地図を切り替え</small></div>
    <div><small>地図の日付</small>{p.places.map(site=><small key={site.locationId}>{nameOf(site)}</small>)}</div>
    {dates.map((d,j)=>{
      return <button key={d} aria-pressed={p.date===d} onClick={()=>change(onDay(p,d,dates))}>
        <span>{short(d)}（{"日月火水木金土"[new Date(d+"T00:00:00Z").getUTCDay()]}）</span>
        {p.places.map((site,i)=>{
          const n = values[j][i];
          return <b key={site.locationId}>{n == null ? "欠測" : n.toLocaleString("ja-JP")+unit}</b>;
        })}
      </button>;
    })}
    {adjacent && <div className="as-deltas" role="status">
      <span>{short(dates[1])}の増減</span>
      {changes.map(({difference,percent},i)=><b key={p.places[i].locationId}>
        {difference==null ? "比較不可" : difference.toLocaleString("ja-JP",{signDisplay:"exceptZero",maximumFractionDigits:1})+unit}
        {percent!=null && <small>{percent.toLocaleString("ja-JP",{signDisplay:"exceptZero",maximumFractionDigits:1})}%</small>}
      </b>)}
    </div>}
    {gapChange!=null && <small className="as-gap">2地点の差は前日から{gapChange===0 ? "変わりません" :
      Math.abs(gapChange).toLocaleString("ja-JP")+unit+(gapChange>0?"広がりました":"縮まりました")}</small>}
  </section>;
}
