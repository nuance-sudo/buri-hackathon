import { useEventHeading } from "./use-event-heading.js";
import { useEffect, useEffectEvent, useState } from "react";
import { comparisonDates } from "../../../../src/passages/attributes.js";
import { shiftDate } from "../../../../src/conversation/calendar.js";
import { nameOf } from "./assist-draft.js";
import { knownVenue, nearby, selectHit, type Topic } from "./event-dialogue.js";
import { hourlyDifference, opening, summarizeDifference } from "./event-query.js";
import { reading, type DemoData } from "./snapshot.js";
import type { SharedSelection } from "./selection-state.js";
import type { EventClick } from "./EventFlow.js";

type Props={setHeading:(heading?:string)=>void; topic:Topic; data:DemoData; plan:SharedSelection; active:boolean;
  select:(topic:Topic)=>void; commit:(info:EventClick)=>boolean};

export function EventFollowup(props:Props) {
  const {topic:t,select,setHeading}=props;
  const single=t.hits.length===1 ? t.hits[0] : undefined;
  const district=t.scope.region && !t.scope.venue && !t.scope.event && !t.site;
  const chooseVenue = !t.site && (t.action==="opening" || (!district && !t.scope.venue));
  const chooseAction = t.action==="peak" && t.comparison && t.from!==undefined;
  const needsChoice = t.issue ? chooseAction : chooseVenue && t.hits.length > 0 && !(t.action==="opening" && single);
  useEventHeading(setHeading, needsChoice ? "候補を選択" : undefined);
  if (t.issue) return <div role="status">{t.issue}
    {chooseAction && <div className="as-options as-needed">
      <button onClick={()=>select({...t,comparison:undefined,issue:undefined})}>ピークを調べる</button>
      <button onClick={()=>select({...t,action:"passages",issue:undefined})}>同じ時間帯で比較</button>
    </div>}</div>;
  if (t.action==="opening" && single) {
    const d=single.detail;
    const multiDay=!!(d.end && d.end!==d.start);
    const at=opening(d,single.day);
    return <div className="as-events"><strong>{d.name} · {single.day}</strong>
      {multiDay && <small>開催期間 {d.start}〜{d.end}</small>}
      <p>{at ? at+"開始" : multiDay ? "長期開催のため、この日の開始時刻は未確認です。" : "この日の開始時刻は未確認です。"}</p>
      <small>{d.venue}</small></div>;
  }
  if (chooseVenue) {
    return <div className="as-events">どの催し・会場ですか？
      {t.hits.map((h,i)=><button className="as-choice" key={i} onClick={()=>select(selectHit(t,h))}>
        {h.detail.name} · {h.detail.venue} · {h.day}{opening(h.detail,h.day) && " · "+opening(h.detail,h.day)+"開始"}</button>)}</div>;
  }
  return <Passages {...props}/>;
}

function Passages({topic:t,data,plan,active,select,commit}:Props) {
  const [status,update]=useState<"ready"|"error">();
  const day=t.day!;
  const hit=t.hits[0];
  const from=t.from!, to=t.to!;
  const hours=Array.from({length:to-from+1},(_,i)=>from+i);
  const places=t.site ? data.sites.filter(s=>s.locationId===t.site)
    : t.scope.venue && hit ? nearby(hit,data.sites).map(x=>x.site)
    : data.sites.filter(s=>t.scope.region && s.areaId===t.scope.region);
  const measured=data.calendar.observed.has(day);
  const prior=t.comparison==="usual" ? comparisonDates(day) : t.comparison==="week" ? [shiftDate(day,-7)] : [];
  const available=prior.every(d=>data.calendar.observed.has(d));
  const read=(site:typeof places[number],date:string,h:number)=>reading(data,{...plan,date,forecast:false},site,h);
  function show(site:typeof places[number],automatic=false) {
    if (!hit || !t.scope.venue || t.comparison==="usual") return false;
    const d=hit.detail;
    const meters=nearby(hit,[site])[0]?.meters;
    const reference=automatic && meters!==undefined ? d.venue+"の基準点に最も近い観測地点（約"+Math.round(meters)+"m）" : d.venue+"周辺";
    return commit({reference,id:site.locationId,name:d.name,start:d.start,end:d.end,date:day,week:t.comparison==="week",
      from,to,age:plan.age,peak:t.action==="peak"});
  }
  const load=useEffectEvent(async(signal:AbortSignal)=>{
    try {
      await data.ensureMeasurements([day,...prior],signal);
      if (signal.aborted) return;
      update("ready");
      // Only use a unique, compact, catalogued venue. A drawn district is not a point.
      if (hit && t.scope.venue && t.hits.length===1 && !t.comparison) {
        const near=nearby(hit,data.sites);
        const auto=knownVenue(hit) && (!near[1] || near[1].meters-near[0].meters>1);
        if ((t.site || auto) && hours.every(h=>read(places[0],day,h)!=null)) show(places[0],!t.site);
      }
    } catch { if (!signal.aborted) update("error"); }
  });
  const enabled=active && measured && available && places.length>0;
  useEffect(()=>{
    if (!enabled) return;
    const ctrl=new AbortController();
    const timer=setTimeout(()=>void load(ctrl.signal),500);
    return ()=>{clearTimeout(timer);ctrl.abort();};
  },[enabled,data,day,plan.revision]);
  if (!places.length) return <p>対象範囲に観測地点がありません。</p>;
  if (!measured || !available) return <p>{day} · {!measured?"この日の実測がありません。":"比較に必要な実測がそろっていません。"}</p>;
  return <div className="as-events">
    <strong>{day} · {t.scope.venue ?? (t.site ? nameOf(places[0]) : t.scope.region==="2"?"総曲輪・西町":"富山駅周辺")}</strong>
    <small>{from===to?from:from+"〜"+to}時台 · 延べ通過数
      {t.comparison==="usual"?" · 直近4週間の同曜日平均と比較":t.comparison==="week"?" · 前週と比較":""}</small>
    <small>来場者数や増減の原因は分かりません。こちらは集計のプレビューです。</small>
    {status!=="ready" ? <p role="status">{status==="error"?"実測を取得できませんでした。":"実測を確認中…"}</p> :
      places.map(site=>{
        const values=hours.map(h=>read(site,day,h));
        const complete=values.every(v=>v!=null);
        let answer="欠測あり";
        if (t.comparison==="usual") {
          const diff=summarizeDifference(hourlyDifference(day,hours,(d,h)=>read(site,d,h)),"");
          if (diff.complete.length) answer=diff.actual.toLocaleString()+"件 · 平均 "+diff.average.toLocaleString()+
            "件 · 差 "+(diff.delta>0?"+":"")+diff.delta.toLocaleString()+"件（"+diff.complete.length+"/"+hours.length+"時間）";
        } else if (complete) {
          const sum=values.reduce((a,b)=>a+b,0);
          answer=sum.toLocaleString()+"件";
          if (t.comparison==="week") {
            const before=hours.map(h=>read(site,prior[0],h));
            answer+=before.every(n=>n!=null)?" · 前週 "+before.reduce((a,b)=>a+b,0).toLocaleString()+"件":" · 前週欠測";
          } else if (t.action==="peak") {
            const best=Math.max(...values);
            answer="ピーク "+hours.filter((_,i)=>values[i]===best).join("・")+"時台 "+best.toLocaleString()+"件";
          }
        }
        return <article key={site.locationId}><b>{nameOf(site)}</b><div>{answer}</div>
          {!t.site && <button onClick={()=>{
            if (!show(site)) select({...t,site:site.locationId});
          }}>{nameOf(site)}を選ぶ</button>}</article>;
      })}
  </div>;
}
