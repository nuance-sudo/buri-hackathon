import { useEffect, useEffectEvent, useState } from "react";
import { limitations } from "./read-tools.js";
import { isPlaceRanking, nameOf } from "./assist-draft.js";
import { passageEvent } from "./event-query.js";
import { reduceFlow, total, type Flow } from "./event-flow.js";
import type { Schedule } from "./map-events.js";
import type { SharedSelection as Plan } from "./selection-state.js";
import { labels, type DemoData } from "./snapshot.js";

type Apply = (next:Plan,route?:string,done?:()=>void,question?:string)=>void;
type Saved = {revision:number; value:Flow};
export type EventClick = {peak?:boolean; reference?:string;name:string; start:string; end?:string; date:string; id:string; week:boolean; from:number; to:number; age:number|null};

function readings(data:DemoData) {
  return (date:string,id:string,hour:number,age:number|null)=>{
    const site=data.sites.find(s=>s.locationId===id);
    const day=data.days.get(date) ?? data.measured.get(date);
    if (!site || !day || age!==null && !day.hasAttributes) return null;
    return day.observe(site,hour,age) ?? null;
  };
}

// A revision belongs to the map only after applyAssist has accepted it.
// Typing and background reads never replace the last accepted event.
export function useEventFlow(data:DemoData,rows:Schedule,plan:Plan,text:string,enabled:boolean,
  automatic:boolean,apply:Apply) {
  const [confirmed,save]=useState<Saved>();
  const [pending,ask]=useState<Saved>();
  const [failure,fail]=useState<string>();
  const current=confirmed?.revision===plan.revision ? confirmed.value : undefined;
  const choice=pending?.revision===plan.revision ? pending.value : undefined;
  const previous=choice ?? current;
  const observe=readings(data);

  function interpret(value:string) {
    if (isPlaceRanking(value)) return;
    if (!enabled || !value.trim() || limitations(value) || /予測|予報|いつ開催|開催場所|会場は|ランキング/.test(value)) return;
    const event=passageEvent(value,rows,data.calendar.today);
    if (!event && (!previous || /イベント|催し|まつり|祭り|展覧会/.test(value) &&
        !/来た|来場|影響|理由|原因|要因/.test(value))) return;
    if (event && !/人通|人が|人流|人出|通過|通った|ピーク|何時|比較|比べ|多かった|少なかった|時台|夕方|昼|日別|朝|夜/.test(value)) return;
    return reduceFlow(previous,value,event,data.sites,observe);
  }

  function commit(s:Flow,question?:string) {
    const dates=[...s.days];
    if (s.compare && data.calendar.observed.has(s.compare)) dates.push(s.compare);
    const places=s.places.map(id=>data.sites.find(site=>site.locationId===id)!);
    apply({...plan,view:places.length===2?"compare":"chart",places,forecast:false,
      date:dates[0],assistDates:dates.length>1?dates:undefined,assistEvent:s.event,
      hour:s.peak!==null && s.kind==="peak"?s.peak:s.from,from:s.from,to:s.to,age:s.age,
      metric:s.kind==="peak"?"peak":s.from===s.to?"hour":"sum",
      area:null,all:false,areaIds:undefined,baseline:undefined,slots:undefined},
      undefined,()=>{ask(undefined);save({value:s,revision:plan.revision+1});},question);
  }

  const draft=interpret(text);
  // A date button is available immediately, even before the typing timer fires.
  function chooseDate(date:string) {
    if (draft?.kind!=="ask" || !draft.eventDays.includes(date)) return;
    ask({value:draft,revision:plan.revision});
  }
  const execute=useEffectEvent(async(signal:AbortSignal)=>{
    if (!draft) return;
    if (draft.kind==="ask") { ask({value:draft,revision:plan.revision}); return; }
    if (["cause","purpose","unique"].includes(draft.kind)) return;
    if (draft.days.some(d=>!data.calendar.observed.has(d))) {
      fail("指定した開催日の実測がありません。"); return;
    }
    const dates=draft.compare?[...draft.days,draft.compare]:draft.days;
    try {
      await data.ensureMeasurements(dates,signal);
      if (signal.aborted) return;
      const next=interpret(text);
      if (!next) return;
      if (next.kind==="peak" && next.peak===null) {
        fail("ピークを一つに特定できません。"); return;
      }
      commit(next,text);
    } catch {
      if (!signal.aborted) fail("実測を取得できませんでした。");
    }
  });
  const active=!!draft;
  useEffect(()=>{
    fail(undefined);
    if (!active || !automatic) return;
    const ctrl=new AbortController();
    const timer=setTimeout(()=>void execute(ctrl.signal),500);
    return ()=>{clearTimeout(timer);ctrl.abort();};
  },[active,automatic,text,plan.revision,data,rows]);

  function click(info:EventClick) {
    const event={name:info.name,dates:[info.start],end:info.end};
    const next=reduceFlow(undefined,text,event,data.sites,observe,info);
    if (!next || next.kind==="ask") return false;
    const selected={...next,reference:info.reference,from:info.from,to:info.to,age:info.age};
    if (info.peak) {
      const result=reduceFlow(selected,"ピーク",undefined,data.sites,observe);
      if (!result || result.peak===null) return false;
      commit(result);
    } else commit(selected);
    return true;
  }
  return {current,draft,interpret,click,chooseDate,failure,reset:()=>ask(undefined)};
}

export function EventAnswer({s,data,select}:{s:Flow;data:DemoData;select?:(date:string)=>void}) {
  const observe=readings(data);
  const name=(id:string)=>nameOf(data.sites.find(site=>site.locationId===id)!);
  const count=(n:number|null)=>n===null?"欠測":n.toLocaleString("ja-JP")+"件";
  const [day]=s.days;
  const [a,b]=s.places;
  function answer() {
    if (s.kind==="ask") return <><p>開催日を選んでください。</p><div className="as-options">
      {s.eventDays.map(d=><button className="as-choice" key={d} disabled={!data.calendar.observed.has(d)} onClick={()=>select?.(d)}>{d}</button>)}</div></>;
    if (s.kind==="purpose") return "通過記録から来場目的は特定できません。";
    if (s.kind==="unique") return "重複を除いた実人数は算出できません。";
    if (s.kind==="cause") return "同日開催ですが、通過数の差だけで因果関係は断定できません。";
    if (s.kind==="peak" && s.peak!==null)
      return <div>{day} ピーク {s.peak}時台 {count(observe(day,a,s.peak,s.age))}</div>;
    const x=total(s,day,a,observe);
    if (b) {
      const y=total(s,day,b,observe);
      return <><div>{day}</div><div>{name(a)} {count(x)}</div><div>{name(b)} {count(y)}</div>
        {x===null || y===null ? "比較不可" : <>
          {x===y?"同数":name(x>y?a:b)+"が多い"}
          {s.previousDifference!=null && (Math.sign(x-y)===Math.sign(s.previousDifference)
            ?" · 前の時間帯と同じ傾向":" · 前の時間帯と順位が変化")}
        </>}</>;
    }
    // DailyReadings already lists the measured dates and switches the map.
    if (s.days.length>1) return null;
    const y=s.compare ? total(s,s.compare,a,observe) : null;
    const listed=s.compare && data.calendar.observed.has(s.compare);
    return <>
      {!listed && <div>{day} {count(x)}</div>}
      {s.compare && <>{!listed && <div>比較日 {s.compare} {count(y)}</div>}
        <b>{x===null || y===null?"比較不可":(s.comparison==="week"?"前週との差 ":"比較日との差 ")+(x>y?"+":"")+count(x-y)}</b></>}
    </>;
  }
  return <div className="as-event-answer" role="status">
    <strong>{s.event} · {s.places.map(name).join("、")}</strong>
    {s.reference && <small>{s.reference} · 来場者数や増減の原因は分かりません。</small>}
    <small>{data.synthetic?"合成データ · ":""}延べ通過数 · {s.age===null?"全体":"推定"+labels[s.age]} · {s.from}{s.to!==s.from?"〜"+s.to:""}時台</small>
    {answer()}
  </div>;
}
