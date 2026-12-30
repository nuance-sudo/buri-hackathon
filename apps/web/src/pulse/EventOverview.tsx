import { useEffect, useRef } from "react";
import type { AreaSummary } from "./event-areas.js";

const clock = new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit"});
const formatTime = (s?:string) => s && Number.isFinite(Date.parse(s)) ? clock.format(new Date(s)) : "";
const categories = new Map([["illumination","イルミネーション"],["exhibition","展示"],["market","マーケット"]]);
const prices = { free:"無料", paid:"有料", mixed:"一部有料" };

export function EventOverview({items,close}:{items:AreaSummary[];close:()=>void}) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    panel.current?.focus({preventScroll:true});
    function escape(e:KeyboardEvent) {
      if(e.key==="Escape" && !e.isComposing){
        e.stopImmediatePropagation();
        close();
      }
    }
    window.addEventListener("keydown",escape,true);
    return ()=>window.removeEventListener("keydown",escape,true);
  },[close]);
  return <div className="event-overview" ref={panel} tabIndex={-1} role="region" aria-label="イベント概要">
    <header>イベント概要 · {items.length}件<button type="button" onClick={close} aria-label="概要を閉じる">×</button></header>
    <div>{items.map((entry,i)=>{
      const start=formatTime(entry.startAt), end=formatTime(entry.endAt);
      const multi=entry.end && entry.end!==entry.start;
      return <article key={i}>
        <small>{[entry.venue,categories.get(entry.category??""),entry.admission && prices[entry.admission]].filter(Boolean).join("　·　")}</small>
        <h3>{entry.name}</h3>
        <p>{entry.start.replaceAll("-","/")}{start && " "+start}
          {multi && " 〜 "+entry.end?.replaceAll("-","/")}{end && (multi?" ":" 〜 ")+end}</p>
        {entry.sources.filter(url=>/^https?:\/\//i.test(url)).map(url=>
          <a key={url} target="_blank" rel="noopener noreferrer" href={url}>
            {/^https?:\/\/(www\.)?(x|twitter)\.com\//i.test(url)?"Xの告知":"Webの告知"} ↗
          </a>)}
      </article>;
    })}</div>
  </div>;
}
