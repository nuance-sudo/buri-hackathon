import { useState } from "react";
import { firstObservationHour } from "../../../../src/conversation/time.js";
import { rangeMode } from "./read-tools.js";
import type { SharedSelection as Plan } from "./selection-state.js";
import { timePresets } from "./assist-time.js";

export function timeTitle(p:Plan) {
  if (!rangeMode(p)) return p.hour+"時台";
  const preset = timePresets(p.date).find(t=>t.from===p.from && t.to===p.to);
  return (preset ? preset.name+" " : "")+p.from+"〜"+p.to+"時台 "+(p.metric==="mean"?"平均":"合計");
}

type Props = { p:Plan; ask:boolean; choose(value:string):void; close():void };
export function AssistTimePicker({p,ask,choose,close}:Props) {
  const first = firstObservationHour(p.date);
  const hours = Array.from({length:24-first},(_,i)=>i+first);
  // The UI uses clock boundaries. The map stores inclusive hourly slots.
  const [start,setStart] = useState(rangeMode(p) ? p.from : p.hour);
  const [end,setEnd] = useState((rangeMode(p) ? p.to : p.hour)+1);
  const clock = (h:number) => String(h).padStart(2,"0")+":00";
  return <section className="as-picker as-time-picker" aria-label="時間帯の選択">
    <div className="lp-row">
      <b>{ask ? "集計する時間帯を選択" : "時間帯を変更"}</b>
      <button aria-label="時間帯の選択を閉じる" onClick={close}>×</button>
    </div>
    <div className="as-presets">
      {timePresets(p.date).map(({name,from,to})=>
        <button key={name} aria-label={name+" "+from+"〜"+to+"時台"}
          aria-pressed={!ask && start===from && end===to+1}
          onClick={()=>choose(from+"-"+to)}>
          <b>{name}</b><small>{from}〜{to}時台</small>
        </button>)}
    </div>
    <div className="as-clock-line" aria-hidden="true">
      {hours.map(h=><i key={h} data-on={h>=start && h<end}/>)}
    </div>
    <div className="as-boundaries">
      <label>開始<select aria-label="開始時刻" value={start} onChange={e=>{
        const h=Number(e.target.value); setStart(h); setEnd(Math.max(end,h+1));
      }}>{hours.map(h=><option key={h} value={h}>{clock(h)}</option>)}</select></label>
      <span>〜</span>
      <label>終了<select aria-label="終了時刻" value={end} onChange={e=>setEnd(Number(e.target.value))}>
        {hours.filter(h=>h>=start).map(h=><option key={h} value={h+1}>{clock(h+1)}</option>)}
      </select></label>
      <button className="as-done" onClick={()=>choose(end===start+1 ? String(start) : start+"-"+(end-1))}>{end-start}時間を反映</button>
    </div>
  </section>;
}
