import { MapDates, onDate, eventMonths } from "./map-events.js";
import { collect } from "../pulse/event-intake.js";
import { useState, useContext } from "react";
import { shiftDate, type Calendar } from "../../../../src/conversation/calendar.js";
import { compareValues } from "../../../../src/conversation/operations.js";
import { labels, type DemoData } from "./snapshot.js";
import { readTools } from "./read-tools.js";
import type { SharedSelection as Plan } from "./selection-state.js";
import { comparisonDay, dateRange, maxDays, onDay, selectedDays } from "./assist-calendar.js";
import { editions, eventSelection, previousWeek } from "../event-history.js";
import { noonWeather, useCalendarWeather } from "../calendar-weather.js";
import { nameOf } from "./assist-draft.js";

export type Picker = "age" | "date" | "time";
const sameName = (a:string,b:string)=>a.toLowerCase().replaceAll(" ","")===b.toLowerCase().replaceAll(" ","");
const short = (d:string) => d.slice(5).replace("-","/");
export function dateTitle(p:Plan) {
  const count = selectedDays(p).length;
  return p.date.replaceAll("-","/") + (count > 1 ? " · " + count + "日" : p.forecast ? " 予測" : " 実測");
}

type Props = {
  data: DemoData; p: Plan; calendar: Calendar; picker: Picker;
  rangeStart?: string;
  change(next: Plan): void; close(): void;
};

export function AssistFilters(props:Props) {
  const {p,change,close} = props;

  return <div className="as-picker" role="group" aria-label="年代と性別">
    <div className="lp-row">
      <b>年代・性別を選ぶ</b>
      <button aria-label="選択欄を閉じる" onClick={close}>×</button>
    </div>
    <div className="as-ages">
      {["全体",...labels].map((label,i)=>{
        const value = i === 0 ? null : i-1;
        return <button key={label} aria-pressed={p.age === value} disabled={!!(p.forecast || p.assistForecastDate) && i > 0}
          onClick={()=>change({...p,age:value})}>{label}</button>;
      })}
    </div>
  </div>;
}

type DateMode = "単日" | "期間" | "複数選択";
export function CalendarPicker({data,p:initial,calendar,rangeStart,change,close}:Props) {
  const local = useContext(MapDates);
  const [loadError,setError] = useState("");
  const [draft,setDraft] = useState(initial);
  const p = {...initial,date:draft.date,forecast:draft.forecast,assistEvent:draft.assistEvent,assistDates:draft.assistDates,assistForecastDate:draft.assistForecastDate};
  const [dirty,setDirty] = useState(false);
  const active = onDate(local.rows,p.date);
  const eventOnly = !calendar.observed.has(p.date) && !calendar.predicted.has(p.date) && active.length>0;
  const yearMonth = p.date.slice(0,7);
  const [month,setMonth] = useState(yearMonth);
  const dates = selectedDays(p);
  const [mode,setMode] = useState<DateMode>(rangeStart ? "期間" : p.assistForecastDate ? "単日" : dates.length>1 ? "複数選択" : "単日");
  const [start,setStart] = useState(rangeStart);
  const [end,setEnd] = useState<string>();
  const multiple = mode==="複数選択";
  const range = mode==="期間";
  const preview = start && end ? dateRange(start,end,calendar) : undefined;
  const selected = range ? preview?.days ?? (start ? [start] : []) : mode==="単日" ? [p.date] : dates;

  const first = month + "-01";
  const offset = (new Date(first+"T00:00:00Z").getUTCDay()+6)%7;
  const weather = useCalendarWeather(month,data.version);
  const events = editions.filter(e=>e.dates.some(d=>d.startsWith(month)))
    .sort((a,b)=>Number(b.dates.includes(p.date))-Number(a.dates.includes(p.date)) || a.dates[0].localeCompare(b.dates[0]));
  const cells = Array.from({length:31}, (_,i) => shiftDate(first,i)).filter(d => d.startsWith(month));
  const last = cells.at(-1)!;
  const available = [...eventMonths(local.rows),...calendar.observed,...calendar.predicted,...editions.flatMap(e=>e.dates),calendar.today,shiftDate(calendar.today,6)];
  const skyOf = (d:string,forecast:boolean) =>
    noonWeather(weather.days.get(d) ?? []) ??
    (d>=calendar.today ? weather.forecast.get(d) ?? (forecast ? noonWeather([],data.predictions.get(d)?.rain?.[12]) : undefined) : undefined);
  function pick(d:string) {
    setDirty(true);
    if (range) {
      if (!start || end) { setStart(d); setEnd(undefined); }
      else if (d<start) { setStart(d); setEnd(start); }
      else setEnd(d);
    } else if (multiple) {
      const next = dates.includes(d) ? dates.filter(v => v !== d) : [...dates,d].sort();
      if (next.length && next.length<=maxDays) setDraft(onDay(p,next.includes(p.date) ? p.date : next[0],next));
    } else {
      setDraft(onDay(p,d,[d],!calendar.observed.has(d) && calendar.predicted.has(d),""));
    }
  }
  const hint = !start ? "開始日を選択（最大7日）" : !end ? short(start)+" 〜 終了日を選択"
    : preview?.issue ?? short(start)+" 〜 "+short(end)+" · "+selected.length+"日間";
  const candidate = range ? preview && !preview.issue ? onDay(p,preview.days[0],preview.days,false,"") : undefined
    : multiple ? p : onDay(p,p.date,[p.date],!!p.forecast,p.assistDates?.length===1?p.assistEvent:"");
  const summary = eventOnly ? short(p.date)+" · イベントのみ" : range ? hint : candidate?.assistEvent ? candidate.assistEvent.split("（")[0]+(eventSelection(selected,candidate.assistEvent)?.comparison ? " · 前週と比較" : " · "+selected.length+"日")
    : selected.length===1 ? selected[0].replaceAll("-","/")+(p.forecast?" 予測":" 実測") : selected.map(short).join("・");
  return <div className="date-sheet" role="group" aria-label="日付の選択">
    <div className="as-date-modes">
      {(["単日","期間","複数選択"] as const).map(m=><button key={m} aria-pressed={mode===m}
        disabled={m!=="単日" && (!!p.forecast || eventOnly)} onClick={()=>{
          if (mode===m) return;
          setDirty(true); setMode(m); setStart(undefined); setEnd(undefined);
          if (m==="単日") setDraft(onDay(p,p.date,[p.date],!!p.forecast,""));
        }}>{m}{m==="複数選択" && multiple && " "+dates.length+"/7"}</button>)}
      <button aria-label="カレンダーを閉じる" onClick={close}>×</button>
    </div>
    <div className="date-scroll">
    <div className="as-month-nav">
      <button aria-label="前の月" disabled={!available.some(d=>d<first)} onClick={()=>setMonth(shiftDate(first,-1).slice(0,7))}>‹</button>
      <select aria-label="表示する月" value={month} onChange={e=>setMonth(e.target.value)}>
        {[...new Set([...available.map(d=>d.slice(0,7)),month])].sort().map(m=>
          <option key={m} value={m}>{m.replace("-","年")}月</option>)}
      </select>
      <button aria-label="次の月" disabled={!available.some(d=>d>last)} onClick={()=>setMonth(shiftDate(last,1).slice(0,7))}>›</button>
    </div>
    <div className="as-month">
      {Array.from("月火水木金土日",d=><small key={d}>{d}</small>)}
      {cells.map((d,i)=>{
        const predicted = !calendar.observed.has(d) && calendar.predicted.has(d);
        const sky = skyOf(d,predicted);
        const names = events.filter(e=>e.dates.includes(d)).map(e=>e.name);
        const dayEvents = onDate(local.rows,d);
        for(const {item} of dayEvents) if(!names.some(n=>sameName(n,item.name)))names.push(item.name);
        const chosen = selected.includes(d);
        return <button key={d} title={[sky?.title,...names].filter(Boolean).join(" · ")}
          data-event={names.length>0 || undefined} style={i === 0 ? {gridColumnStart:offset+1} : undefined}
          disabled={(!calendar.observed.has(d) && ((!predicted && !dayEvents.length) || mode!=="単日")) ||
            (multiple && (chosen ? dates.length === 1 : dates.length >= maxDays))}
          aria-label={d+(predicted?" 予測":"")} aria-pressed={chosen}
          data-focus={range ? d===start || d===end : p.date===d} onClick={()=>pick(d)}>{i+1}{predicted && <sup>予</sup>}{sky && <span className="as-sky">{sky.icon}</span>}</button>;
      })}
    </div>
    <small>{weather.error ? "天気を取得できません" : "原則12時の観測 · 予は予報"}　{p.date.startsWith(month) && skyOf(p.date,!!p.forecast)?.title}</small>
    {p.date.startsWith(month) && active.length>0 && <div className="calendar-events">
      <strong>{short(p.date)} のイベント · {active.length}件</strong>
      {active.map(({item,labels},i)=><div key={i}>{item.name}<small>{labels.join("・") || item.venue}　{short(item.date)}{item.end_date?"〜"+short(item.end_date):""}</small></div>)}
    </div>}
    {local.load && <label className="local-events">イベント JSON を読み込む
      <input type="file" multiple accept=".json" onChange={async e=>{
        const files=Array.from(e.target.files??[]);
        if(!files.length)return;
        try {
          const receipts=(await Promise.all(files.map(async f=>JSON.parse(await f.text())))).flat();
          local.load?.(collect(receipts).rows);
          local.show(undefined);setError("");
        } catch {setError("収集回とファイル形式を確認してください");}
      }}/>{loadError}</label>}
    {events.filter(e=>!e.dates.includes(p.date) || !active.some(({item})=>sameName(item.name,e.name))).map(e=><button className="as-event" key={e.name+e.dates[0]} title={e.name}
      disabled={!e.dates.every(d=>calendar.observed.has(d))}
      aria-pressed={p.assistEvent===e.name && e.dates.includes(p.date) && !range}
      onClick={()=>{
        setDirty(true); setMode(e.dates.length>1?"複数選択":"単日");
        setDraft(onDay(p,e.dates[0],e.dates,false,e.name));
      }}>
      {short(e.dates[0])}{e.dates.length>1 && "〜"+short(e.dates.at(-1)!)}　{e.name}{!e.dates.every(d=>calendar.observed.has(d)) && "（実測未収録）"}
    </button>)}
    </div>
    <div className="date-confirm">
      <span role="status" data-error={!!preview?.issue}>{summary}</span>
      {dirty && <button onClick={close}>キャンセル</button>}
      <button className="as-done" disabled={dirty && !candidate} onClick={()=>{
        close();
        if (dirty && candidate) change(candidate);
      }}>{dirty ? range ? "期間を反映" : "反映" : "完了"}</button>
    </div>
  </div>;
}

export function dailyValues(data:DemoData, p:Plan, dates:string[]) {
  const {read} = readTools(data);
  const unit = p.metric==="mean" ? "件/時" : "件";
  const adjacent = dates.length===2 && shiftDate(dates[0],1)===dates[1];
  const weekly = dates.length===2 && shiftDate(dates[0],7)===dates[1];
  const values = dates.map(d => {
    const row = comparisonDay(p,d);
    return p.places.map(site=>read(row,site));
  });
  const gaps = values.map(([a,b])=>a==null || b==null ? null : Math.abs(a-b));
  const gapChange = adjacent && gaps[0]!=null && gaps[1]!=null
    ? Math.round((gaps[1]-gaps[0])*10)/10 : null;
  const selection = p.assistEvent ? eventSelection(dates,p.assistEvent) : undefined;
  const totals = (period:string[]) => p.places.map(site=>{
    const samples = period.flatMap(d=>{
      const row = comparisonDay(p,d);
      if (p.metric==="hour") return [read(row,site)];
      return Array.from({length:row.to-row.from+1},(_,i)=>read(row,site,row.from+i));
    });
    if (samples.some(n=>n==null)) return null;
    const sum = samples.reduce<number>((a,n)=>a+n!,0);
    return p.metric==="mean" ? sum/samples.length : sum;
  });
  const current = selection ? totals(selection.event.dates) : [];
  const prior = selection?.comparison ? totals(previousWeek(selection.event)) : [];
  const changes = prior.length ? prior.map((n,i)=>compareValues(n,current[i]))
    : !selection && (adjacent || weekly) ? values[1].map((n,i)=>compareValues(values[0][i],n))
    : [];
  return { unit, adjacent, weekly, values, gapChange, changes, selection, current, prior };
}

export function DailyReadings({data,p,change}:{data:DemoData;p:Plan;change(next:Plan):void}) {
  const dates = selectedDays(p);
  if (dates.length < 2 && !(p.assistDates && p.assistEvent && eventSelection(dates,p.assistEvent))) return null;
  const { unit, adjacent, weekly, values, gapChange, changes, selection, current, prior } = dailyValues(data,p,dates);
  const format = (n:number|null)=>n==null ? "欠測" : n.toLocaleString("ja-JP",{maximumFractionDigits:1})+unit;
  const week = selection ? previousWeek(selection.event) : [];
  const available = week.every(d=>data.calendar.observed.has(d));
  return <section className="as-daily" aria-label="日別の延べ通過数">
    {selection && <div className="lp-row">
      <a href={selection.event.source} target="_blank" rel="noreferrer">{selection.event.name}</a>
      <button className="as-week" disabled={!available} onClick={()=>change(onDay(p,selection.event.dates[0],
        selection.comparison ? selection.event.dates : [...week,...selection.event.dates]))}>
        {selection.comparison ? "開催期間のみ" : available ? "前週と比較" : "前週データなし"}
      </button>
    </div>}
    <div className="lp-row"><b>{selection ? "公表日程の通過数" : adjacent ? "前日との比較" : weekly ? "前週との比較" : "日別の比較"}</b><small>日付を選ぶと地図を切り替え</small></div>
    <div><small>地図の日付</small>{p.places.map(site=><small key={site.locationId}>{nameOf(site)}</small>)}</div>
    {selection && <div><span>開催期間</span>{current.map((n,i)=><b key={i}>{format(n)}</b>)}</div>}
    {selection?.comparison && <div><span>前週同曜日</span>{prior.map((n,i)=><b key={i}>{format(n)}</b>)}</div>}
    {changes.length > 0 && <div className="as-deltas" role="status">
      <span>{selection || weekly ? "前週比" : short(dates[1])+"の増減"}</span>
      {changes.map(({difference,percent},i)=><b key={p.places[i].locationId}>
        {difference==null ? "比較不可" : difference.toLocaleString("ja-JP",{signDisplay:"exceptZero",maximumFractionDigits:1})+unit}
        {percent!=null && <small>{percent.toLocaleString("ja-JP",{signDisplay:"exceptZero",maximumFractionDigits:1})}%</small>}
      </b>)}
    </div>}
    {dates.map((d,j)=>{
      return <button key={d} aria-pressed={p.date===d} onClick={()=>change(comparisonDay(p,d))}>
        <span>{short(d)}（{"日月火水木金土"[new Date(d+"T00:00:00Z").getUTCDay()]}）{p.assistForecastDate && (d===p.assistForecastDate ? "予測" : "実測")}</span>
        {p.places.map((site,i)=>{
          const n = values[j][i];
          return <b key={site.locationId}>{n == null ? "欠測" : n.toLocaleString("ja-JP")+unit}</b>;
        })}
      </button>;
    })}
    {!selection && gapChange!=null && <small className="as-gap">2地点の差は前日から{gapChange===0 ? "変わりません" :
      Math.abs(gapChange).toLocaleString("ja-JP")+unit+(gapChange>0?"広がりました":"縮まりました")}</small>}
  </section>;
}
