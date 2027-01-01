import { venuePoint } from "../../../../src/events/intake.js";
import type { Location } from "../../../../src/contracts/models.js";
import { scheduleDates, type Calendar } from "../../../../src/conversation/calendar.js";
import { firstObservationHour } from "../../../../src/conversation/time.js";
import { haversineDistanceMeters as distance } from "../tram/analysis.js";
import { placeGroups } from "./assist-draft.js";
import { activeTerms } from "./edits.js";
import { assistTime } from "./assist-time.js";
import { searchEvents, venueFor, matchesRow, requestedVenues, type Hit } from "./event-query.js";
import type { Schedule } from "./map-events.js";
import type { Flow } from "./event-flow.js";

type Operation="list"|"opening"|"passages"|"peak";
type Scope={region?:"1"|"2"; venue?:string; event?:string; eventId?:string; occurrenceId?:string};
export type Topic={
  scope:Scope; hits:Hit[]; day?:string; action:Operation;
  comparison?:"usual"|"week"; site?:string; from?:number; to?:number;
  issue?:string;
};
export function regionOf(q:string) {
  return /総曲輪|西町/.test(q) ? "2" : /富山駅|駅前/.test(q) ? "1" : undefined;
}
export function searchTopic(q:string,hits:Hit[],day:string|undefined,rows:Schedule):Topic {
  const venue=venueFor(q,rows)?.name;
  const text=activeTerms(q.normalize("NFKC")).replace(/\s/g,"").toLowerCase();
  const event=unique(rows.filter(r=>matchesRow(text,r)).map(r=>r.item.name));
  const eventId=event && unique(hits.map(h=>h.detail.eventId ?? ""));
  return {action:"list",day,hits,scope:{region:regionOf(q),venue,event,...(eventId && {eventId})}};
}
export function selectHit(topic:Topic,hit:Hit):Topic {
  const {eventId,occurrenceId,venue,name}=hit.detail;
  return {...topic,day:hit.day,scope:{venue,event:name,eventId,occurrenceId},hits:[hit],issue:undefined};
}

const unique=(items:string[])=>new Set(items).size===1 ? items[0] : undefined;
export function followEvent(input:string,previous:Topic|undefined,flow:Flow|undefined,
  rows:Schedule,calendar:Calendar,base:string,sites:Location[]=[]):Topic|undefined {
  const q=activeTerms(input.normalize("NFKC")).replace(/\s/g,"").toLowerCase();
  if (!q || /予測|ランキング|売上|リアルタイム|移動人数/.test(q)) return;
  const near=/近く|周辺|付近|そのへん|その辺/.test(q);
  const opening=/何時から|開始時刻|開場時間|何時に始/.test(q);
  const traffic=/人通り|人流|通過|人出|ピーク|混雑|人が多/.test(q);
  const peak=/ピーク|最多|何時|いつ/.test(q) && traffic;
  const usual=/普段|いつも/.test(q);
  const week=/前週|先週/.test(q);
  const clear=/比較(?:は|を)?(?:やめ|解除|なし)/.test(input);
  const dateOnly=/^(?:じゃあ|やっぱり)?(?:(?:\d+月)?\d+日|昨日|今日|明日)(?:は|にして|に変更)?[?。]?$/.test(q);
  const named=rows.some(r=>matchesRow(q,r));
  const venue=venueFor(q,rows)?.name;
  const fresh=named || !!venue;

  // Explicit camera queries stay on the existing place/flow route.
  const both=previous?.scope.eventId && /両方|両会場|2会場|北口.*南口|南口.*北口/.test(q) &&
    /比較|比べ|人通り/.test(q) && !opening && !fresh;
  if (both && previous.day) {
    const {eventId,event}=previous.scope;
    const hits=searchEvents(previous.day+" のイベント",rows,calendar,previous.day,false).hits
      .filter(h=>h.detail.eventId===eventId);
    return {action:"list",day:previous.day,scope:{eventId,event},hits};
  }
  const selectedVenue=previous?.scope.eventId && /北口|南口/.test(q) && previous.hits.some(h=>
    h.detail.venue.includes("北口") || h.detail.venue.includes("南口"));
  if (!fresh && !selectedVenue && placeGroups(q,sites).length) return;
  const prior=fresh ? undefined : previous;
  const usualFlow=flow && !prior && !fresh && flow.days.length===1 && flow.places.length===1 && usual;
  if (!prior && !fresh && !usualFlow) return;
  const related=near || /その会場|そこ|それ|同じ/.test(q);
  const limit=/来場|参加者|実人数|原因|要因|影響|おかげ|なぜ/.test(q);
  if (limit && (prior || named) && !flow) return {action:"list",scope:{},hits:[],issue:"延べ通過数から来場者数・実人数や増減の原因は特定できません。"};
  if (!opening && !selectedVenue && !(near && (traffic || usual || week || prior)) &&
      !(prior && (dateOnly || clear || usual || week || related || /時間指定をやめ/.test(input) || /^(?:終日|一日|\d+時|夕方|昼)/.test(q))) &&
      !usualFlow) return;
  if (fresh && !near && !opening) return;
  const anchor=prior?.day ?? flow?.days[0] ?? base;
  const dates=scheduleDates(q,{date:anchor,forecast:false},calendar);
  const day=dates.length ? dates[0] : prior?.day ?? (usualFlow ? anchor : undefined);
  const scope:Scope=fresh ? {venue,region:regionOf(q)} : {...prior?.scope};
  if (scope.region && /そのへん|その辺/.test(q)) {
    scope.venue=undefined;
    scope.event=undefined;
    scope.eventId=undefined;
    scope.occurrenceId=undefined;
  }
  const action:Operation=opening && !traffic ? "opening" : peak ? "peak" :
    traffic || usual || week || near || clear ? "passages" : prior?.action ?? "list";
  const topic:Topic={action,scope,day,hits:prior?.hits ?? [],
    comparison:clear ? undefined : usual ? "usual" : week ? "week" : prior?.comparison,
    site:usualFlow ? flow.places[0] : prior?.site};

  if (dates.length>1 || (dates.length && !day)) return {...topic,issue:"対象日を1日指定してください。"};
  if (fresh) {
    const found=searchEvents(q,rows,calendar,anchor,false,undefined,venueFor(q,rows));
    topic.hits=found.hits;
    if (named) {
      scope.event=unique(found.hits.map(h=>h.detail.name));
      scope.eventId=unique(found.hits.map(h=>h.detail.eventId ?? "")) || undefined;
    }
    if (!day && found.hits.length && (found.hits.length===1 || scope.eventId) &&
        found.hits.every(h=>h.day===found.hits[0].day && (!h.detail.end || h.detail.end===h.detail.start)))
      topic.day=found.hits[0].day;
  } else if (day && prior && day!==prior.day) {
    const place=scope.venue ?? (scope.region==="2"?"総曲輪":scope.region==="1"?"富山駅":"");
    topic.hits=searchEvents(day+" "+place,rows,calendar,day,false,undefined,
      scope.venue ? {kind:"venue",name:scope.venue}:undefined).hits.filter(h=>
        (!scope.event || h.detail.name===scope.event) && (!scope.eventId || h.detail.eventId===scope.eventId) &&
        (!scope.occurrenceId || h.detail.occurrenceId===scope.occurrenceId));
  }
  if (selectedVenue && prior && topic.hits.length) {
    const names=requestedVenues(q,topic.hits.map(h=>h.detail.venue));
    topic.hits=topic.hits.filter(h=>names.includes(h.detail.venue));
    scope.venue=unique(names);
  }
  if (!topic.day) return {...topic,issue:"対象日を1日指定してください。"};
  if (action==="list") return topic;
  const district=scope.region && !scope.venue && !scope.event && !/その会場|そのイベント/.test(q);
  if (!topic.site && (!district || action==="opening")) {
    if (!topic.hits.length) return {...topic,issue:"この日の開催情報を確認できません。"};
    if (action==="opening" && topic.hits.length!==1) return topic;
    if (action==="opening" && topic.hits.length===1) scope.event=topic.hits[0].detail.name;
    if (!scope.venue) scope.venue=unique(topic.hits.map(h=>h.detail.venue));
    if (!scope.venue && /その会場/.test(q)) scope.region=undefined;
  }

  const first=firstObservationHour(topic.day);
  const time=assistTime(q,topic.day,first).parsed;
  if (action!=="opening" && (time.kind==="pair" || time.kind==="ask") && /[0-9]時/.test(q))
    return {...topic,issue:"集計する時間帯を1つ指定してください。"};
  const peakHour=usualFlow ? flow.peak : null;
  const whole=/一日|終日|時間指定をやめ/.test(input);
  topic.from=whole ? first : time.kind==="hour" ? time.hour : time.kind==="range" ? time.from :
    peakHour ?? prior?.from ?? (usualFlow ? flow.from : first);
  topic.to=whole ? 23 : time.kind==="hour" ? time.hour : time.kind==="range" ? time.to :
    peakHour ?? prior?.to ?? (usualFlow ? flow.to : 23);
  if (topic.comparison && action==="peak")
    return {...topic,issue:"ピークを調べるか、同じ時間帯で比較するか選んでください。"};
  return topic;
}

export function groupHits(hits:Hit[]) {
  const groups=new Map<string,Hit[]>();
  for (const hit of hits) {
    const id=hit.detail.eventId;
    if (!id) continue;
    const key=JSON.stringify([id,hit.day]);
    const group=groups.get(key) ?? [];
    group.push(hit);
    groups.set(key,group);
  }
  return [...groups.values()];
}

export function venuePair(hits:Hit[],sites:Location[]) {
  const venues = new Map<string,Hit>();
  for (const hit of hits) {
    if (hit.day!==hits[0].day || !hit.detail.eventId || hit.detail.eventId!==hits[0].detail.eventId) return;
    venues.set(hit.detail.venue,hit);
  }
  if (venues.size!==2) return;
  const pair=[...venues.values()].map(hit=>nearby(hit,sites)[0]?.site);
  if (!pair[0] || !pair[1] || pair[0].locationId===pair[1].locationId) return;
  return pair as [Location,Location];
}

export function nearby(hit:Hit,sites:Location[]) {
  return sites.map(site=>({site,meters:distance(hit.center,[site.longitude,site.latitude])}))
    .filter(s=>s.meters<=800).sort((a,b)=>a.meters-b.meters);
}

// Match the catalogue point as well as the label. Never promote an arbitrary
// polygon centroid (for example a festival route) to a precise venue.
export function knownVenue(hit:Hit) {
  const reference=venuePoint(hit.detail.venue);
  return !!reference && distance(reference,hit.center)<2 &&
    hit.ring.every(p=>distance(reference,p)<=100);
}
