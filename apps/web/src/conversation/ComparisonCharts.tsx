import { shiftDate } from "../../../../src/conversation/calendar.js";
import { firstObservationHour } from "../../../../src/conversation/time.js";
import { comparisonDay, selectedDays } from "./assist-calendar.js";
import { nameOf } from "./assist-draft.js";
import { dailyValues } from "./AssistFilters.js";
import { readTools, rangeMode } from "./read-tools.js";
import type { SharedSelection as Plan } from "./selection-state.js";
import type { DemoData } from "./snapshot.js";

const color = (index:number) => index ? "var(--as-b)" : "var(--ac)";
const count = (n:number|null,unit="件") => n == null ? "欠測" : n.toLocaleString("ja-JP")+unit;
const signed = (n:number) => n.toLocaleString("ja-JP",{signDisplay:"exceptZero",maximumFractionDigits:1});

export function weeklyPair(p:Plan) {
  const dates = selectedDays(p);
  return !p.assistEvent && dates.length === 2 && shiftDate(dates[0],7) === dates[1];
}

type PlotProps = {
  p:Plan;
  labels:string[];
  hours:number[];
  hourly:(number|null)[][];
  choose(hour:number):void;
};

export function HourPlot({p,labels,hours,hourly,choose}:PlotProps) {
  const high = Math.max(1,...hourly.flat().map(v=>v ?? 0));
  return <div className="as-plot">{hours.map((h,i)=>{
    const label = h+"時台 "+hourly[i].map((v,j)=>labels[j]+" "+count(v)).join("、");
    return <button key={h} title={label} aria-label={label}
      aria-pressed={rangeMode(p) ? h >= p.from && h <= p.to : h === p.hour}
      onClick={()=>choose(h)}>
      {hourly[i].map((v,j)=><i key={j} style={{height:v ? Math.max(1,v/high*100)+"%" : 0,background:color(j)}}/>)}
      {((h%4===0 && h!==hours[0]+1) || i===0 || h===23) && <span>{h}</span>}
    </button>;
  })}</div>;
}

type WeekProps = {
  p:Plan;
  data:DemoData;
  time:string;
  change(next:Plan):void;
  choose(hour:number):void;
  edit(index:number):void;
};

export function WeekCharts({p,data,time,change,choose,edit}:WeekProps) {
  const dates = selectedDays(p);
  const {values,changes,unit} = dailyValues(data,p,dates);
  const {read} = readTools(data);
  const days = dates.map(d=>comparisonDay(p,d));
  const first = Math.max(...dates.map(firstObservationHour));
  const hours = Array.from({length:24-first},(_,i)=>first+i);
  const labels = days.map(day=>day.date.slice(5).replace("-","/")+(day.forecast ? " 予測" : " 実測"));
  return <>{p.places.map((site,i)=>{
    const max = Math.max(1,...values.map(row=>row[i] ?? 0));
    const {difference,percent} = changes[i];
    const hourly = hours.map(h=>days.map(day=>read(day,site,h)));
    return <section className="as-week-chart" key={site.locationId} aria-label={nameOf(site)+"の前週比較"}>
      <div className="as-result">
        <div className="lp-row"><button className="as-week-site" onClick={()=>edit(i)}>{nameOf(site)} ▾</button>
          <small>{time}</small></div>
        <strong role="status">前週比　{difference == null ? "比較不可" : signed(difference)+unit}
          {percent != null && <small>（{signed(percent)}%）</small>}</strong>
        {days.map((day,j)=><button className="as-meter as-week-day" key={day.date}
          aria-pressed={p.date===day.date} onClick={()=>change(day)}>
          <span className="lp-row"><span><i style={{background:color(j)}}/>{labels[j]}</span>
            <b>{count(values[j][i],unit)}</b></span>
          <span className="as-week-track"><i style={{width:((values[j][i] ?? 0)/max*100)+"%",background:color(j)}}/></span>
        </button>)}
        <small>日付を選ぶと地図を切り替え</small>
      </div>
      <div className="as-history">
        <div className="lp-row as-sub"><b>時間別の推移</b><small>棒を選んで時刻を変更</small></div>
        <HourPlot {...{p,labels,hours,hourly,choose}}/>
      </div>
    </section>;
  })}</>;
}
