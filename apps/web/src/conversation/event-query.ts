import { scheduleDates, shiftDate, type Calendar } from "../../../../src/conversation/calendar.js";
import { comparisonDates } from "../../../../src/passages/attributes.js";
import { namedEvents, editions } from "../event-history.js";
import { haversineDistanceMeters as distance } from "../tram/analysis.js";
import type { Position } from "../pulse/geometry.js";
import type { AreaSummary } from "../pulse/event-areas.js";
import { dayAreas, type Schedule } from "./map-events.js";

const normalize = (s:string) => s.normalize("NFKC").toLowerCase().replace(/\s/g,"").replace(/ぶり会議/g,"burikaigi");
const short = (s:string) => normalize(s).replace(/^第\d+回/,"").split("(")[0].replace(/20\d\d年?$/,"");
export function eventIntent(text:string, rows:Schedule, today:string) {
  const q = normalize(text);
  if (/参加者数|来場者数|動員数|売上|乗客|乗車人数/.test(q)) return;
  const why = /なんで|なぜ|どうして|理由|要因|原因|何があった/.test(q);
  if (why && /人|通行|混[雑んむ]|増|減|多|少|賑|にぎ|空いて|何があった/.test(q)) return "why";
  const history = namedEvents(q,today).matches.length;
  // Preserve existing edition, historical comparison and attendance limitation paths.
  if (history && /人|通行|比較|比べ|前週|普段|ピーク|混雑|予測/.test(q)) return;
  if (/イベント|催し|何かある|なんかある|何かやって|なんかやって|何かやる|なんかやる/.test(q) ||
      (history && /どこ|いつ|会場|場所|開催|詳細/.test(q)) ||
      rows.some(({item})=>short(item.name).length>=3 && q.includes(short(item.name)))) return "search";
}

export type Hit = {day:string; detail:AreaSummary; center:Position};
const station:Position = [137.213071,36.70125];
const downtown:Position = [137.214615,36.689072];
export function searchEvents(text:string, rows:Schedule, calendar:Calendar, date:string, why:boolean, point?:Position) {
  const q = normalize(text);
  const region = /総曲輪|西町/.test(q) ? downtown : /富山駅|駅前/.test(q) ? station : undefined;
  const area = (why && point) || region;
  const history = namedEvents(q,calendar.today);
  const matches = rows.filter(({item})=>short(item.name).length>=3 && q.includes(short(item.name)));
  const named = matches.length || history.matches.length;
  let dates = scheduleDates(q,{date,forecast:false},calendar);
  if (/今週末|来週末/.test(q)) {
    const dow = new Date(calendar.today).getUTCDay();
    const sat = shiftDate(calendar.today,6-(dow||7)+(q.includes("来週末")?7:0));
    dates = [sat,shiftDate(sat,1)];
  } else if (!dates.length && named) {
    dates = [...new Set([...matches.map(r=>r.item.date),...history.candidates.map(e=>e.dates[0])])].sort().reverse();
  } else if (!dates.length) {
    dates = [date];
  }
  const hits:Hit[] = [];
  const year = q.match(/20\d{2}/)?.[0] ?? (/去年|昨年|今年|来年/.test(q)
    ? String(Number(calendar.today.slice(0,4)) + (/来年/.test(q)?1:/今年/.test(q)?0:-1)) : undefined);
  for (const day of new Set(dates)) {
    if (!day || (named && year && !day.startsWith(year))) continue;
    for (const {ring,summaries} of dayAreas(rows,day)) {
      const points = ring.slice(0,-1);
      const center = points.reduce<Position>((a,p)=>[a[0]+p[0]/points.length,a[1]+p[1]/points.length],[0,0]);
      if (area && distance(center,area)>800) continue;
      for (const detail of summaries) {
        if (named && !matches.some(r=>r.item.name===detail.name) &&
            !history.candidates.some(e=>e.name===detail.name && e.dates.includes(day))) continue;
        hits.push({day,detail,center});
      }
    }
  }
  const missing = editions.filter(e=>history.candidates.includes(e) && dates.some(d=>d && e.dates.includes(d)) &&
    !hits.some(h=>short(h.detail.name)===short(e.name) && e.dates.includes(h.day)));
  return {dates,hits,area,missing:area ? [] : missing};
}

// Half-open intervals in Japan time. A partial hour cannot be split into minute counts.
export function overlap(detail:AreaSummary, day:string, hour:number) {
  if (!detail.startAt || !detail.endAt) return undefined;
  const start = Date.parse(detail.startAt), end = Date.parse(detail.endAt);
  if (!(start<end)) return undefined;
  const t = Date.parse(day+"T00:00:00+09:00")+hour*3600000;
  return start<t+3600000 && end>t;
}

export function hourlyDifference(day:string, hours:number[], read:(date:string,h:number)=>number|null) {
  const prior = comparisonDates(day);
  return hours.map(hour=>{
    const actual = read(day,hour);
    const values = prior.map(d=>read(d,hour));
    if (actual==null || values.some(v=>v==null)) return {hour,actual,delta:null};
    const average = (values as number[]).reduce((a,b)=>a+b,0)/4;
    return {hour,actual,delta:actual-average};
  });
}
