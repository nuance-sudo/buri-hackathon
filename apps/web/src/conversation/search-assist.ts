import MiniSearch from "minisearch";
import { useLayoutEffect, useMemo, useRef } from "react";
import type { Location } from "../../../../src/contracts/models.js";
import { scheduleDates, type Calendar } from "../../../../src/conversation/calendar.js";
import type { Position } from "../pulse/geometry.js";

import { nameOf } from "./assist-draft.js";
import { activeTerms } from "./edits.js";
import type { Topic } from "./event-dialogue.js";
import type { Hit } from "./event-query.js";
import { dayAreas, type Schedule } from "./map-events.js";
import { aliases } from "./place-aliases.js";


type Row = Schedule[number];
type Candidate = {id:string; title:string; subtitle:string; meta?:string};
export type SearchSuggestion = Candidate & (
  {kind:"event"; event:Row} | {kind:"site"; locationId:string}
);
type Doc = {id:string; name:string; aliases:string; venue:string; tags:string};
const categories = new Map(Object.entries({
  exhibition:"展示 展覧会 企画展", sports:"スポーツ", music:"音楽 ライブ コンサート",
  market:"マルシェ マーケット", festival:"祭り まつり フェス", food:"グルメ フード",
  workshop:"ワークショップ 体験", culture:"文化", fireworks:"花火", art:"美術 アート",
}));
const related: [RegExp,string][] = [
  [/エコリンク|スケート/,"スケート アイススケート"],
  [/イルミネーション|ライトアップ/,"イルミ ライトアップ"],
  [/マルシェ|マーケット/,"マルシェ マーケット"],
  [/蟹フェア/,"カニ"],
];

const segmenter = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter("ja", {granularity:"word"}) : undefined;
const kana = (s:string) => s.replace(/[ぁ-ゖ]/g,c=>String.fromCharCode(c.charCodeAt(0)+96));

export function tokenizeJapanese(text:string) {
  const normalized = text.normalize("NFKC").toLowerCase();
  const terms = new Set<string>();
  for (const part of segmenter?.segment(normalized) ?? []) {
    if (part.isWordLike && [...part.segment].length >= 2) terms.add(kana(part.segment));
  }
  // Include pairs across word boundaries (切り + 紙), never across separate aliases.
  for (const word of kana(normalized).match(/[\p{L}\p{N}ー]+/gu) ?? []) {
    const chars = [...word];
    for (let i=1;i<chars.length;i++) terms.add(chars[i-1]+chars[i]);
  }
  return [...terms];
}

export function buildSearchIndex(rows:Schedule, sites:Location[]) {
  const miniSearch = new MiniSearch<Doc>({
    fields:["name","aliases","venue","tags"], tokenize:tokenizeJapanese,
    searchOptions:{boost:{name:3,aliases:2.5,venue:2}, prefix:true},
  });
  const entries = new Map<string,SearchSuggestion>();
  for (const site of sites) {
    const id="point:"+site.locationId, name=nameOf(site);
    miniSearch.add({id,name,aliases:[site.displayName,aliases[Number(site.locationId)-1]].join(" "),venue:"",tags:""});
    entries.set(id,{id,kind:"site",title:name,subtitle:"観測地点",locationId:site.locationId});
  }
  // Row numbers are local to a single immutable snapshot, never used to resolve a newer feed.
  rows.forEach((row,i)=>{
    const {item,labels}=row;
    const id="event:"+i;
    const tags=related.filter(([pattern])=>pattern.test(item.name)).map(([,words])=>words);
    tags.push(categories.get(item.category ?? "") ?? item.category ?? "");
    miniSearch.add({id,name:item.name,aliases:labels.join(" "),venue:item.venue,tags:tags.join(" ")});
    const time=item.start_at && (!item.end_date || item.end_date===item.date) ? new Date(item.start_at).toLocaleTimeString("ja-JP",
      {timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit"}) : "";
    entries.set(id,{id,kind:"event",event:row,title:item.name,subtitle:item.venue,
      meta:[item.date,item.end_date && "〜"+item.end_date,time].filter(Boolean).join(" ")});
  });
  return {miniSearch,entries};
}
type Index = ReturnType<typeof buildSearchIndex>;

export function useSearchAssistIndex(rows:Schedule,sites:Location[]) {
  const last=useRef<Index | undefined>(undefined);
  const index=useMemo(()=>{
    try { return buildSearchIndex(rows,sites); }
    catch { return undefined; }
  },[rows,sites]);
  useLayoutEffect(()=>{ if (index) last.current=index; },[index]);
  return index ?? last.current;
}

export function stripFilterQuery(raw: string): string {
  return activeTerms(raw.normalize("NFKC"))
    .replace(/(?:20\d{2}年)?\d{1,2}月\d{1,2}日(?:まで|から)?/g, " ")
    .replace(/(?:20\d{2}\/)?\d{1,2}\/\d{1,2}/g, " ")
    .replace(/(?:昨日|今日|きょう|明日|あした|おととい|あさって|先週末|今週末|来週末|先週|今週|来週|前日|前週)/g, " ")
    .replace(/\d{1,2}時(?:台|頃|ごろ|半)?(?:まで|から)?/g, " ")
    .replace(/(?:午前中?|午後|終日|一日|朝だけ|夕方|昼間|夜だけ|だけ|同じ時間|同時刻|変更|にして|で見る|にする|[月火水木金土日]曜日)/g, " ")
    .replace(/(?<!\d)[0-7]0代|70歳以上|男性|女性|全体|年代|性別/g, " ")
    .replace(/(?:人通り|人流|通過数|通行量?|人出|混[雑んむみ]|にぎわい|賑わい|ピーク|比較|比べ(?:る|て|たい)?|教えて|知りたい|見たい|調べて|探して|イベント|催し)/g, " ")
    .trim();
}


export const hasSearchableTerms = (text:string) => tokenizeJapanese(stripFilterQuery(text)).length>0;
function datesFor(text:string,calendar:Calendar,base:string) {
  return scheduleDates(activeTerms(text.normalize("NFKC")), {date:base,forecast:false},calendar).filter((d):d is string=>!!d);
}
const onDay = (row:Row,date:string) => row.item.date<=date && date<=(row.item.end_date ?? row.item.date);

export function searchAssist(index:Index|undefined,text:string,calendar:Calendar,base:string) {
  const results:SearchSuggestion[]=[];
  if (!index) return results;
  const q=stripFilterQuery(text);
  const dates=datesFor(text,calendar,base);
  const terms=tokenizeJapanese(q);
  if (!terms.length) return results;
  for (const hit of index.miniSearch.search(q)) {
    if (terms.length>3 && hit.queryTerms.length<2 && !terms.some(t=>t.length>2 && hit.terms.includes(t))) continue;
    const entry=index.entries.get(String(hit.id));
    if (!entry) continue;
    if (entry.kind==="event" && dates.length && !dates.some(day=>onDay(entry.event,day))) continue;
    results.push(entry);
    if (results.length===4) break;
  }
  return results;
}

export function reconcileEventSelection(row:Row,rows:Schedule,calendar:Calendar,base:string,text:string) {
  const missing={status:"missing"} as const;
  if (!rows.includes(row)) return missing;
  const day=datesFor(text,calendar,base).find(d=>onDay(row,d)) ??
    (onDay(row,base) ? base : [...calendar.observed].sort().reverse().find(d=>onDay(row,d)) ?? row.item.date);
  const hits:Hit[]=[];
  for (const {ring,summaries} of dayAreas([row],day)) {
    if (!row.rings.includes(ring)) continue;
    const points=ring.slice(0,-1);
    const center=points.reduce<Position>((a,p)=>[a[0]+p[0]/points.length,a[1]+p[1]/points.length],[0,0]);
    for (const detail of summaries) {
      if (detail.name===row.item.name && detail.start===row.item.date && detail.startAt===row.item.start_at)
        hits.push({day,detail,center,ring});
    }
  }
  if (!hits.length) return missing;
  const topic:Topic={action:"list",day,hits,scope:{event:row.item.name,
    venue:hits.length===1 ? hits[0].detail.venue : undefined}};
  return {status:"selected",topic} as const;
}

export function reconcileSiteSelection(id:string,sites:Location[]) {
  const site=sites.find(s=>s.locationId===id);
  return site ? {status:"selected",site} as const : {status:"missing"} as const;
}
