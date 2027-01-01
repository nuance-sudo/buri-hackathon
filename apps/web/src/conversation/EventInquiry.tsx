import { useEventHeading } from "./use-event-heading.js";
import { useContext, useEffect, useEffectEvent, useState } from "react";
import type { Location } from "../../../../src/contracts/models.js";
import { shiftDate } from "../../../../src/conversation/calendar.js";
import { comparisonDates } from "../../../../src/passages/attributes.js";
import { firstObservationHour } from "../../../../src/conversation/time.js";
import { haversineDistanceMeters as distance } from "../tram/analysis.js";
import type { Position } from "../pulse/geometry.js";
import { MapDates } from "./map-events.js";
import { groupHits, searchTopic, selectHit, venuePair, type Topic } from "./event-dialogue.js";
import { opening, hourlyDifference, overlap, searchEvents, summarizeDifference } from "./event-query.js";
import { nameOf } from "./assist-draft.js";
import { reading, type DemoData } from "./snapshot.js";
import type { SharedSelection as Plan } from "./selection-state.js";

const point = (s:Location):Position => [s.longitude,s.latitude];
const clock = (t:string) => new Date(t).toLocaleTimeString("ja-JP",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit"});
type Mode = "search" | "why";
type Props = {
  setHeading: (heading?:string)=>void;
  selected?: Topic;
  remember?:(topic:Topic)=>void;
  onPassages?(info:import("./EventFlow.js").EventClick):boolean;
  focus?: ReturnType<typeof import("./event-query.js").venueFor>;
  text:string; data:DemoData; base:Plan; draft:ReturnType<typeof import("./assist-draft.js").interpretDraft>;
  apply(p:Plan):void; busy:boolean;
};

export function EventInquiry({intent,...props}:Props & {intent:Mode|"ambiguous"}) {
  if (intent!=="ambiguous") return <EventResults {...props} why={intent==="why"}/>;
  return <EventChoice {...props}/>;
}

function EventChoice(props:Props) {
  const [mode,select] = useState<Mode>();
  useEventHeading(props.setHeading, mode ? undefined : "内容を選択");
  return <>
    {!mode && <p role="status">何を調べますか？</p>}
    <div className="as-tabs" role="group" aria-label="調べたい内容">
      <button type="button" aria-pressed={mode==="search"} onClick={()=>select("search")}>イベントを探す</button>
      <button type="button" aria-pressed={mode==="why"} onClick={()=>select("why")}>人通りの変化を見る</button>
    </div>
    {mode && <EventResults {...props} why={mode==="why"}/>}
  </>;
}

function EventResults({setHeading,selected,remember,onPassages,focus,text,data,base,draft,why,apply,busy}:Props & {why:boolean}) {
  const map = useContext(MapDates);
  const {calendar,sites} = data;
  const [choice,choose] = useState("");
  const [picked,pick]=useState<{eventId:string;day:string}>();
  const [loaded,load] = useState("");
  const explicit = draft.named ? [...new Set(draft.groups.slice(-draft.named).flat())] : undefined;
  const current = base.view!=="home" && base.places.length===1 ? base.places[0] : undefined;
  const site = sites.find(s=>s.locationId===choice) ?? (explicit ? explicit.length===1 ? explicit[0] : undefined :
    /総曲輪|西町|駅前|富山駅/.test(text) ? undefined : current);
  const found = selected ? {dates:[selected.day],hits:selected.hits,area:undefined,missing:[]}
    : searchEvents(text,map.rows,calendar,map.date ?? base.date,why,site && point(site),focus);
  const groups=groupHits(found.hits);
  const chosen=selected ? undefined : groups.find(g=>g[0].day===picked?.day && g[0].detail.eventId===picked.eventId);
  const {area}=found;
  const dates=chosen ? [chosen[0].day] : found.dates;
  const hits=chosen ?? found.hits;
  const missing=chosen ? [] : found.missing;
  const day = dates.length===1 ? dates[0] : undefined;
  const topic=selected ?? searchTopic(text,hits,day,map.rows);
  if (chosen) topic.scope={event:chosen[0].detail.name,eventId:chosen[0].detail.eventId,
    venue:chosen.length===1 ? chosen[0].detail.venue : undefined};
  const record=useEffectEvent(()=>{if (!why) remember?.(topic);});
  useEffect(()=>{record();},[why,text,day,map.rows,picked]);
  const measured = day && calendar.observed.has(day);
  useEffect(()=>{
    if (!day || !measured || !why || !site) return;
    const abort = new AbortController();
    data.ensureMeasurements([day,...comparisonDates(day)],abort.signal).then(()=>{
      if (!abort.signal.aborted) load(day);
    },()=>{ if (!abort.signal.aborted) load("error"); });
    return ()=>abort.abort();
  },[data,day,why,measured,site]);
  const showGroups=!why && !selected && !chosen && groups.length>0;
  const needsChoice = showGroups && dates.every(Boolean);
  useEventHeading(setHeading, needsChoice ? "候補を選択" : undefined);
  if (dates.some(d=>!d)) return <p>日付を確認してください。</p>;
  const near = (center:Position) => sites.filter(s=>distance(point(s),center)<=800)
    .sort((a,b)=>distance(point(a),center)-distance(point(b),center));
  const p = draft.plan;
  function windowFor(date:string) {
    const keepTime = draft.timeGiven || (why && base.view!=="home" && !base.slots);
    const from = keepTime ? (p.metric==="hour"?p.hour:p.from) : firstObservationHour(date);
    const to = keepTime ? (p.metric==="hour"?p.hour:p.to) : 23;
    return {from,to,hour:from};
  }
  function display(date:string,s:Location,compare:boolean,detail:import("./event-query.js").Hit["detail"]) {
    if (!why && onPassages?.({name:detail.name,start:detail.start,end:detail.end,
      date,id:s.locationId,week:compare,...windowFor(date),age:p.age})) return;
    apply({...p,...windowFor(date),date,places:[s],forecast:false,view:"chart",metric:"sum",
      all:false,area:null,areaIds:undefined,slots:undefined,baseline:undefined,assistEvent:undefined,
      assistDates:compare?[shiftDate(date,-7),date]:undefined});
  }

  const venues=[...new Set(hits.map(h=>h.detail.venue))];
  const multi=!why && !!day && venues.length>1 && groupHits(hits).length===1 &&
    hits.every(h=>h.detail.eventId && h.detail.eventId===hits[0].detail.eventId);
  const pair=multi && day && calendar.observed.has(day) ? venuePair(hits,sites) : undefined;
  function showVenues() {
    if (!day) return;
    const [first,...additional]=hits.map(({detail,ring})=>({ring,venue:detail.venue,occurrenceId:detail.occurrenceId}));
    remember?.(topic);
    map.show(day,{...first,additional});
  }
  function compareVenues() {
    if (!day || !pair) return;
    apply({...p,...windowFor(day),date:day,places:pair,forecast:false,view:"compare",metric:"sum",
      all:false,area:null,areaIds:undefined,slots:undefined,baseline:undefined,assistEvent:undefined,assistDates:undefined});
  }
  const window = day && windowFor(day);
  const differences = why && site && day && window && loaded===day
    ? hourlyDifference(day,Array.from({length:window.to-window.from+1},(_,i)=>window.from+i),
        (date,h)=>reading(data,{...p,date,forecast:false},site,h)) : [];
  const {complete,actual,average,delta,percent,direction,top} = summarizeDifference(differences,text);
  const candidates = explicit?.length ? explicit : sites;
  const signed = (value:number) => (value>0?"+":"")+value.toLocaleString("ja-JP")+"件";
  const scale = Math.max(1,...complete.map(r=>Math.abs(r.delta)));
  return <div className="as-events">
    {focus && <strong>対象 · {focus.name}</strong>}
    <b>{why?"人通りの変化と周辺イベント":showGroups?"検索候補":"開催情報"} · {hits.length+missing.length+
      (showGroups ? groups.length-hits.filter(h=>h.detail.eventId).length : 0)}件</b>
    <small>{dates.join("、")}{area && !topic.scope.eventId && " · 中心から約800m以内"}</small>
    {why && <>
      <label>観測地点 <select value={site?.locationId ?? ""} onChange={e=>choose(e.target.value)}>
        <option value="" disabled>地点を選択</option>
        {candidates.map(s=><option key={s.locationId} value={s.locationId}>{nameOf(s)}</option>)}
      </select></label>
      <div role="status">{!day ? "比較する日を1日指定してください。" : !measured ? "この日の実測はありません。" :
        !site ? "地点を選ぶと直近4週間の同曜日と比較できます。" :
        loaded==="error" ? "実測を取得できませんでした。" : loaded!==day ? "実測を確認中…" :
        !complete.length ? "同じ時間の実測が4週分そろっていません。" :
        <>{window && (window.from===window.to ? window.from : window.from+"〜"+window.to)}時台 · 直近4週間の同曜日平均と比較
          {complete.length!==differences.length && <div>欠測を除く{complete.length}/{differences.length}時間で比較</div>}
          <p>合計 {actual.toLocaleString("ja-JP")}件（平均 {average.toLocaleString("ja-JP")}件）</p>
          <p>平均との差 <b>{signed(delta)}{percent!==null && "（"+(percent>0?"+":"")+Number(percent.toFixed(1))+"%）"}</b></p>
          <p>{top ? <>{direction===0?"差":direction<0?"減少幅":"増加幅"}が最大の<b>{top.hour}時台</b>は{top.actual.toLocaleString("ja-JP")}件（平均より{Math.abs(top.delta).toLocaleString("ja-JP")}件{top.delta<0?"減":"増"}）です。</> :
            "比較できた時間帯に"+(direction===0?"差":direction<0?"減少":"増加")+"はありません。"}</p>
          <details>
            <summary>時間別の差と開催時間</summary>
            {differences.map(({hour,delta})=>{
              const names = hits.filter(h=>overlap(h.detail,h.day,hour)).map(h=>h.detail.name);
              return <div className="as-event-hour" key={hour}>
                <span>{hour}時</span>
                <span className="as-event-bar">{delta!=null && <i style={{
                  width:Math.abs(delta)/scale*50+"%",left:(delta<0?50+delta/scale*50:50)+"%",
                  backgroundColor:delta<0?"#bd7628":"#148574"}}/>}</span>
                <span>{delta==null?"欠測":signed(delta)}</span>
                {names.length>0 && <small>{names.join("、")}</small>}
              </div>;
            })}
            <small>開催時刻が分かる催しを、少しでも重なる時間帯に表示します。</small>
          </details>
        </>}</div>
      <small>開催と人通りの変化が重なっても、原因は特定できません。</small>
    </>}
    {!hits.length && !missing.length && <p>該当するイベントを登録情報から見つけられませんでした。</p>}
    {missing.map(e=><a key={e.source+e.dates[0]} href={e.source} target="_blank" rel="noreferrer">{e.name} · {e.dates.join("、")}（会場は出典で確認）</a>)}
    {showGroups && groups.map(group=>{
      const {detail,day}=group[0];
      const labels=[...new Set(group.map(h=>h.detail.venue))];
      return <button className="as-choice" type="button" key={JSON.stringify([detail.eventId,day])} disabled={busy}
        onClick={()=>pick({eventId:detail.eventId!,day})}>
        {detail.name} · {day} · {labels.join("・")}
      </button>;
    })}
    {chosen && <button type="button" onClick={()=>pick(undefined)}>検索候補に戻る</button>}
    {multi && !showGroups && <div>
      <div className="as-options">
        <button disabled={busy} onClick={showVenues}>{venues.length}会場を地図で見る</button>
        {pair && <button disabled={busy} onClick={compareVenues}>2会場の人通りを比較</button>}
      </div>
      {pair && <small>{venues[0]} · {nameOf(pair[0])} ／ {venues[1]} · {nameOf(pair[1])}</small>}
    </div>}
    {hits.map(({detail:d,day:date,center,ring},i)=>{
      if (showGroups && d.eventId) return null;
      const same = top && overlap(d,date,top.hour);
      const prior = shiftDate(date,-7);
      const choices = site && why ? [site] : near(center).slice(0,3);
      return <article key={i}>
        <strong>{d.name}</strong>
        <div>{date} · {d.venue}</div>
        {d.end && d.start!==d.end && <small>開催期間 {d.start}〜{d.end}</small>}
        <small>{opening(d,date) ? opening(d,date)+(d.endAt?"〜"+clock(d.endAt):"開始") : "開催時間未確認"}</small>
        {top && <p>{same===undefined?"同日開催 · 時間の重なりは不明":top.hour+"時台と開催時間が"+(same?"重なります":"重なりません")}</p>}
        <div className="as-options">
          <button disabled={busy} onClick={()=>{remember?.(selectHit(topic,hits[i]));map.show(date,{ring,venue:d.venue,occurrenceId:d.occurrenceId});}}>地図で見る</button>
          {d.sources.filter(url=>/^https?:\/\//i.test(url)).map((url,j)=><a key={url} href={url} target="_blank" rel="noreferrer">出典{j+1}</a>)}
        </div>
        {calendar.observed.has(date) ? choices.length ? <>
          <b className="as-action-label">調べたい地点のボタンを押してください</b>
          {choices.map(s=>
            <div className="as-site-actions" key={s.locationId}>
              <button type="button" disabled={busy} onClick={()=>display(date,s,false,d)}>{nameOf(s)}の人通り</button>
              {calendar.observed.has(prior) && <button type="button" aria-label={nameOf(s)+"を前週と比較"} disabled={busy} onClick={()=>display(date,s,true,d)}>前週と比較</button>}
            </div>)}
        </> : <small>会場から800m以内に観測地点がありません。</small> : <small>この日の人流実測はありません。</small>}
      </article>;
    })}
  </div>;
}
