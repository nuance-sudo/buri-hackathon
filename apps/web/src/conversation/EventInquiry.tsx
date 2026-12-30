import { useContext, useEffect, useState } from "react";
import type { Location } from "../../../../src/contracts/models.js";
import { shiftDate } from "../../../../src/conversation/calendar.js";
import { comparisonDates } from "../../../../src/passages/attributes.js";
import { firstObservationHour } from "../../../../src/conversation/time.js";
import { haversineDistanceMeters as distance } from "../tram/analysis.js";
import type { Position } from "../pulse/geometry.js";
import { MapDates } from "./map-events.js";
import { hourlyDifference, overlap, searchEvents } from "./event-query.js";
import { nameOf } from "./assist-draft.js";
import { reading, type DemoData } from "./snapshot.js";
import type { SharedSelection as Plan } from "./selection-state.js";

const point = (s:Location):Position => [s.longitude,s.latitude];
const clock = (t:string) => new Date(t).toLocaleTimeString("ja-JP",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit"});
export function EventInquiry({text,data,base,draft,why,apply,busy}:{
  text:string; data:DemoData; base:Plan; draft:ReturnType<typeof import("./assist-draft.js").interpretDraft>;
  why:boolean; apply(p:Plan):void; busy:boolean;
}) {
  const map = useContext(MapDates);
  const {calendar,sites} = data;
  const [choice,choose] = useState("");
  const [loaded,load] = useState("");
  const explicit = draft.named ? draft.groups[0] : undefined;
  const current = base.view!=="home" && base.places.length===1 ? base.places[0] : undefined;
  const site = sites.find(s=>s.locationId===choice) ?? (explicit ? explicit.length===1 ? explicit[0] : undefined :
    /総曲輪|西町|駅前|富山駅/.test(text) ? undefined : current);
  const {dates,hits,area,missing} = searchEvents(text,map.rows,calendar,map.date ?? base.date,why,site && point(site));
  const day = dates.length===1 ? dates[0] : undefined;
  const measured = day && calendar.observed.has(day);
  useEffect(()=>{
    if (!why || !day || !measured || !site) return;
    const abort = new AbortController();
    data.ensureMeasurements([day,...comparisonDates(day)],abort.signal).then(()=>{
      if (!abort.signal.aborted) load(day);
    },()=>{ if (!abort.signal.aborted) load("error"); });
    return ()=>abort.abort();
  },[data,day,why,measured,site]);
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
  function display(date:string,s:Location,compare:boolean) {
    apply({...p,...windowFor(date),date,places:[s],forecast:false,view:"chart",metric:"sum",
      all:false,area:null,areaIds:undefined,slots:undefined,baseline:undefined,assistEvent:undefined,
      assistDates:compare?[shiftDate(date,-7),date]:undefined});
  }
  const window = day && windowFor(day);
  const differences = why && site && day && window && loaded===day
    ? hourlyDifference(day,Array.from({length:window.to-window.from+1},(_,i)=>window.from+i),
        (date,h)=>reading(data,{...p,date,forecast:false},site,h)) : [];
  const complete = differences.filter(r=>r.delta!==null);
  const decrease = /減|少な|空いて/.test(text);
  const top = complete.filter(r=>decrease ? r.delta!<0 : r.delta!>0)
    .sort((a,b)=>Math.abs(b.delta!)-Math.abs(a.delta!))[0];
  const candidates = explicit?.length ? explicit : sites;
  const signed = (value:number) => (value>0?"+":"")+value+"件";
  const scale = Math.max(1,...complete.map(r=>Math.abs(r.delta!)));
  return <div className="as-events">
    <b>{why?"人通りの変化と周辺イベント":"開催情報"} · {hits.length+missing.length}件</b>
    <small>{dates.join("、")}{area && " · 中心から約800m以内"}</small>
    {why && <>
      <label>観測地点 <select value={site?.locationId ?? ""} onChange={e=>choose(e.target.value)}>
        <option value="" disabled>地点を選択</option>
        {candidates.map(s=><option key={s.locationId} value={s.locationId}>{nameOf(s)}</option>)}
      </select></label>
      <div role="status">{!day ? "比較する日を1日指定してください。" : !measured ? "この日の実測はありません。" :
        !site ? "地点を選ぶと直近4週間の同曜日と比較できます。" :
        loaded==="error" ? "実測を取得できませんでした。" : loaded!==day ? "実測を確認中…" :
        !complete.length ? "同じ時間の実測が4週分そろっていません。" :
        <>{window && window.from+"〜"+window.to+"時台"} · 直近4週間の同曜日平均と比較
          <p>{top ? <><b>{top.hour}時台</b>の{decrease?"減少":"増加"}幅が最大で、通過数は{top.actual}件（平均より{Math.abs(top.delta!)}件{decrease?"減":"増"}）です。</> :
            "比較できた時間帯に"+(decrease?"減少":"増加")+"はありません。"}</p>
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
          {complete.length!==differences.length && <small>欠測を除く{complete.length}時間を比較</small>}
        </>}</div>
      <small>開催と人通りの変化が重なっても、原因は特定できません。</small>
    </>}
    {!hits.length && !missing.length && <p>該当するイベントを登録情報から見つけられませんでした。</p>}
    {missing.map(e=><a key={e.source+e.dates[0]} href={e.source} target="_blank" rel="noreferrer">{e.name} · {e.dates.join("、")}（会場は出典で確認）</a>)}
    {hits.map(({detail:d,day:date,center},i)=>{
      const same = top && overlap(d,date,top.hour);
      const prior = shiftDate(date,-7);
      return <article key={i}>
        <strong>{d.name}</strong>
        <div>{date} · {d.venue}</div>
        <small>{d.startAt && d.endAt ? clock(d.startAt)+"〜"+clock(d.endAt) : "開催時間未確認"}</small>
        {top && <p>{same===undefined?"同日開催 · 時間の重なりは不明":top.hour+"時台と開催時間が"+(same?"重なります":"重なりません")}</p>}
        <div className="as-options">
          <button disabled={busy} onClick={()=>map.show(date)}>地図で見る</button>
          {d.sources.filter(url=>/^https?:\/\//i.test(url)).map((url,j)=><a key={url} href={url} target="_blank" rel="noreferrer">出典{j+1}</a>)}
        </div>
        {calendar.observed.has(date) ? (site && why ? [site] : near(center).slice(0,3)).map(s=>
          <div className="as-options" key={s.locationId}>
            <button disabled={busy} onClick={()=>display(date,s,false)}>{nameOf(s)}の人通り</button>
            {calendar.observed.has(prior) && <button disabled={busy} onClick={()=>display(date,s,true)}>前週と比較</button>}
          </div>) : <small>この日の人流実測はありません。</small>}
      </article>;
    })}
  </div>;
}
