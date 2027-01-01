import { scheduleDates, shiftDate, type Calendar } from "../../../../src/conversation/calendar.js";
import { cameraNames } from "../../../../src/conversation/assist.js";
import { compareValues } from "../../../../src/conversation/operations.js";
import { comparisonDates } from "../../../../src/passages/attributes.js";
import { namedEvents, editions } from "../event-history.js";
import { haversineDistanceMeters as distance } from "../tram/analysis.js";
import type { Position } from "../pulse/geometry.js";
import type { AreaSummary } from "../pulse/event-areas.js";
import { dayAreas, type Schedule } from "./map-events.js";
import { activeTerms } from "./edits.js";
import { aliases } from "./place-aliases.js";
import { limitations } from "./read-tools.js";

const normalize = (s:string) => s.normalize("NFKC").toLowerCase().replace(/\s/g,"").replace(/ぶり会議/g,"burikaigi");
const short = (s:string) => normalize(s).replace(/^第\d+回/,"").split("(")[0].replace(/20\d\d年?$/,"");
const placeNames = new Set([...cameraNames,...aliases.flatMap(a=>a.split("|"))].map(normalize));
function mentionsEvent(q:string,name:string) {
  const term = short(name);
  return term.length>=3 && !placeNames.has(term) && q.includes(term);
}
export function matchesSchedule(q:string, item:Schedule[number]["item"]) {
  if (mentionsEvent(q,item.name)) return true;
  // A catalog title such as 「画家：色の世界」 can be asked for as 「画家展」.
  const title = normalize(item.name).split(/[:(]/)[0];
  return item.category==="exhibition" && title.length>=2 && !placeNames.has(title) &&
    mentionsEvent(q,title+"展");
}
export function matchesRow(q:string,row:Schedule[number]) {
  if (matchesSchedule(q,row.item) || row.aliases?.some(name=>mentionsEvent(q,name))) return true;
  // A station-side qualifier may replace the station prefix in the title.
  if (!row.eventId || !/北口|南口/.test(q)) return false;
  const title=short(row.item.name).replace(/^富山駅(?:前|北口|南口)?(?:の)?/,"");
  return mentionsEvent(q,title);
}

export function requestedVenues(text:string,venues:string[]) {
  const q=normalize(activeTerms(text.normalize("NFKC")));
  const labels=[...new Set(venues)];
  const matches=labels.filter(name=>{
    const side=name.match(/北口|南口/)?.[0];
    return (name.length>=3 && q.includes(normalize(name))) || (side && q.includes(side));
  });
  // A cancelled side may disappear from the feed. Never widen an explicit side to its opposite.
  return matches.length || /北口|南口/.test(q) ? matches : labels;
}

export function namesEvent(text:string,rows:Schedule,today:string) {
  const q=normalize(activeTerms(text.normalize("NFKC")));
  return rows.some(row=>matchesRow(q,row)) || namedEvents(q,today).matches.length>0;
}
export function eventIntent(text:string, rows:Schedule, today:string) {
  const q = normalize(activeTerms(text.normalize("NFKC")));
  if (limitations(q) || /参加者数|来場者数|動員数|売上/.test(q)) return;
  if (/(?:イベント|催し)(?:じゃなく|ではなく|は?不要)/.test(q)) return;
  const traffic = /人通り|人出|人流|通行|通過|混[雑んむみ]|賑|にぎわ|空いて|人(?:が|は|も)?(?:多|少|増|減)|増え|減っ/.test(q);
  if (traffic && /なんで|なぜ|どうして|理由|要因|原因/.test(q)) return "why";
  const history = namedEvents(q,today).matches.length;
  // Preserve existing edition, historical comparison and attendance limitation paths.
  if (history && /人|通行|比較|比べ|前週|普段|ピーク|混雑|予測/.test(q)) return;
  // Only a narrow overlap between schedule and traffic questions needs Decisions.
  // In particular, a bare date, a place or an unfinished comparison is never a trigger.
  const happened = /(?:何[かが]|なに[かが]|なんか)(?:あった|起きた)/.test(q);
  const event = /イベント|催し/.test(q);
  if ((happened && !event) || (event && traffic && /影響|せい|おかげ|関係/.test(q))) return "ambiguous";
  if (event || /(?:何か|なにか|なんか)(?:ある|やって|やる)/.test(q) ||
      (history && /どこ|いつ|会場|場所|開催|詳細/.test(q)) ||
      rows.some(row=>matchesRow(q,row))) return "search";
}

// Monday-start weeks based on calendar.today. A bare weekday is left to the existing date confirmation.
function relativeDates(q:string, today:string) {
  const match = q.match(/(先|今|来)週(?:の)?(末|[月火水木金土日]曜(?:日)?)/);
  if (!match) return /[月火水木金土日]曜/.test(q) ? [undefined] : undefined;
  const offset = match[1]==="先" ? -7 : match[1]==="来" ? 7 : 0;
  const monday = shiftDate(today,offset-(new Date(today).getUTCDay()+6)%7);
  if (match[2]==="末") return [shiftDate(monday,5),shiftDate(monday,6)];
  return [shiftDate(monday,"月火水木金土日".indexOf(match[2][0]))];
}
export type Hit = {day:string; detail:AreaSummary; center:Position; ring:Position[]};
const station:Position = [137.213071,36.70125];
const downtown:Position = [137.214615,36.689072];
export function searchEvents(text:string, rows:Schedule, calendar:Calendar, date:string, why:boolean, point?:Position, focus?:ReturnType<typeof venueFor>) {
  const q = normalize(activeTerms(text.normalize("NFKC")));
  const region = /総曲輪|西町/.test(q) ? downtown : /富山駅|駅前/.test(q) ? station : undefined;
  const area = (why && point) || region;
  const venue=focus?.name;
  const history = namedEvents(q,calendar.today);
  const matches = rows.filter(row=>matchesRow(q,row));
  const matchedIds = new Set(matches.map(r=>r.eventId));
  const candidates = rows.filter(r=>r.eventId ? matchedIds.has(r.eventId) : matches.includes(r));
  const requested = requestedVenues(q,candidates.flatMap(r=>r.labels));
  const named = matches.length || history.matches.length;
  let dates = scheduleDates(q,{date,forecast:false},calendar);
  if (!dates.length) dates = relativeDates(q,calendar.today) ?? [];
  if (!dates.length && venue && !named) {
    dates=[...new Set(rows.filter(r=>r.item.venue===venue || r.labels.includes(venue)).map(r=>r.item.date))].sort();
    if (!dates.length) dates=[date];
  } else if (!dates.length && named) {
    const observed = [...calendar.observed].sort().reverse();
    const selected = candidates.map(({item})=>item.end_date
      ? observed.find(d=>d>=item.date && d<=item.end_date!) ?? item.date
      : item.date);
    dates = [...new Set([...selected,...history.candidates.map(e=>e.dates[0])])].sort().reverse();
  } else if (!dates.length) {
    dates = [date];
  }
  const hits:Hit[] = [];
  const year = q.match(/20\d{2}/)?.[0] ?? (/去年|昨年|今年|来年/.test(q)
    ? String(Number(calendar.today.slice(0,4)) + (/来年/.test(q)?1:/今年/.test(q)?0:-1)) : undefined);
  for (const day of new Set(dates)) {
    if (!day || ((named || venue) && year && !day.startsWith(year))) continue;
    for (const {ring,summaries} of dayAreas(rows,day)) {
      const points = ring.slice(0,-1);
      const center = points.reduce<Position>((a,p)=>[a[0]+p[0]/points.length,a[1]+p[1]/points.length],[0,0]);
      for (const detail of summaries) {
        if (area && distance(center,area)>800 && (why || !detail.eventId || !matchedIds.has(detail.eventId))) continue;
        if (venue && detail.venue!==venue && !rows.some(r=>r.item.venue===venue && r.item.name===detail.name &&
          r.item.date===detail.start && r.labels.includes(detail.venue))) continue;
        if (detail.eventId && named && !requested.includes(detail.venue)) continue;
        if (named && !(detail.eventId ? matchedIds.has(detail.eventId) : matches.some(r=>r.item.name===detail.name)) &&
            !history.candidates.some(e=>e.name===detail.name && e.dates.includes(day))) continue;
        hits.push({day,detail,center,ring});
      }
    }
  }
  const missing = editions.filter(e=>history.candidates.includes(e) && dates.some(d=>d && e.dates.includes(d)) &&
    !hits.some(h=>short(h.detail.name)===short(e.name) && e.dates.includes(h.day)));
  return {dates,hits,area,missing:area || venue ? [] : missing};
}

// Half-open intervals in Japan time. A partial hour cannot be split into minute counts.
export function overlap(detail:AreaSummary, day:string, hour:number) {
  if ((detail.end && detail.end!==detail.start) || !detail.startAt || !detail.endAt) return undefined;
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

export function summarizeDifference(rows:ReturnType<typeof hourlyDifference>, text:string) {
  const complete = rows.filter((r):r is {hour:number; actual:number; delta:number} =>
    r.actual!==null && r.delta!==null);
  const actual = complete.reduce((n,r)=>n+r.actual,0);
  const delta = complete.reduce((n,r)=>n+r.delta,0);
  const average = actual-delta;
  const percent = complete.length ? compareValues(average,actual).percent : null;
  // A neutral "何かあった？" must not choose an increase by default.
  const direction = /減|少な|空いて/.test(text) ? -1 : /増|多|混[雑んむみ]|賑|にぎわ/.test(text) ? 1 : 0;
  const top = complete.filter(r=>r.delta!==0 && (!direction || Math.sign(r.delta)===direction))
    .sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta))[0];
  return {complete,actual,average,delta,percent,direction,top};
}

// Resolve one edition only. A short title shared by several events must stay a search.
export function passageEvent(text:string, rows:Schedule, today:string) {
  const q = normalize(activeTerms(text.normalize("NFKC")));
  const history = namedEvents(q,today);
  if (history.matches.length) {
    const ordered = history.candidates.slice().sort((a,b)=>b.dates[0].localeCompare(a.dates[0]));
    const latest = ordered[0];
    if (!latest || ordered.some(e=>e.label!==latest.label ||
      (e!==latest && e.dates[0].slice(0,4)===latest.dates[0].slice(0,4)))) return;
    return latest;
  }
  if (rows.some(r=>r.eventId && matchesRow(q,r))) return;
  const matches = rows.filter(({item})=>matchesSchedule(q,item) ||
    item.name.split(/[\s（(]+/).some(word=>word.length>=3 && /展$|祭$|まつり$/.test(word) && mentionsEvent(q,word)));
  if (!matches.length || new Set(matches.map(r=>r.item.name)).size!==1) return;
  if (matches.some(r=>r.eventId)) return;
  const {name} = matches[0].item;
  const dates = new Set<string>();
  for (const {item} of matches) {
    for (let day=item.date; day<=(item.end_date ?? item.date); day=shiftDate(day,1)) {
      dates.add(day);
      if (dates.size>7) return;
    }
  }
  const days = [...dates].sort();
  if (days.some((d,i)=>i>0 && d!==shiftDate(days[i-1],1))) return;
  return {name,dates:days};
}

export function venueFor(text:string, rows:Schedule) {
  text = normalize(activeTerms(text.normalize("NFKC")));
  const names = new Set(rows.flatMap(r=>[r.item.venue,...r.labels])
    .filter(name=>name.length>=3 && text.includes(normalize(name))));
  if (names.size!==1) return;
  const [name]=names;
  if (!/^(総曲輪|富山駅|西町|駅前)$/.test(name)) return {kind:"venue" as const,name};
}

// A period spanning several dates does not describe daily opening hours.
export function opening(d:AreaSummary, day:string) {
  if (!d.startAt || (d.end && d.end!==d.start) || day!==d.start) return;
  const t=Date.parse(d.startAt);
  if (Number.isFinite(t) && new Date(t+9*3600000).toISOString().slice(0,10)===day)
    return new Date(t).toLocaleTimeString("ja-JP",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit"});
}
