import { createHash } from "node:crypto";
import { collect, norm, type Item, type MapRow, type Receipt } from "./intake.js";

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

// Split before reconciliation so a cancellation for a single venue stays local.
// Retain the original venue list as explicit evidence of one project.
type Expanded = Item & {parentVenue?:string; family?:string};
const day = (time:string)=>new Date(Date.parse(time)+9*3600_000).toISOString().slice(0,10);
// The published January notice lists two separate market dates at the ticket
// office. Correct only that notice, before matching cancellations by venue.
function reviewedItem(item:Item):Expanded[] {
  if (norm(item.name)!=="zozottotown" || !["富山駅","富山駅みどりの窓口前付近"].includes(norm(item.venue)) ||
      item.venues?.length || !["2027-01-04","2027-01-10"].includes(item.date) ||
      !(item.source_url==="https://toyamadays.com/archives/49098618.html" ||
        item.source_url==="https://x.com/toyamasokuhou/status/2137473791261306889")) return [item];
  if (item.date==="2027-01-04" && item.end_date==="2027-01-10" && !item.start_at &&
      !item.end_at && item.event_status==="scheduled") return [];
  if (item.end_date && item.end_date!==item.date) return [item];
  return [{...item,venue:"富山駅 みどりの窓口前付近",parentVenue:"富山駅"}];
}

function splitItem(item:Item):Expanded[] {
  const venues=[...item.venues ?? []];
  const shows=(item.programme ?? []).filter(p=>p.kind==="main" && day(p.start_at)>=item.date &&
    day(p.start_at)<=(item.end_date??item.date));
  if (!venues.length && shows.length<2) return [item];
  if (/山王(まつり|祭)/.test(item.name)) return [item];
  // A district such as 富山駅 can be a collective label for the listed squares.
  // An explicitly mapped primary venue remains a venue even if omitted below.
  const primaryName=norm(item.venue);
  const collective=/^(富山駅|総曲輪)(周辺)?$/.test(primaryName) ||
    venues.some(v=>primaryName.includes(norm(v.name)));
  if (!venues.length || !collective) {
    venues.unshift({name:item.venue,venue_reference:item.venue_reference,reported_point:item.reported_point});
  }
  const parentVenue=venues.some(v=>norm(v.name)===primaryName) ? undefined : item.venue;
  const family=digest([norm(item.name),item.date,item.end_date??item.date,venues.map(v=>norm(v.name)).sort()]);
  return venues.flatMap(place=>{
    const primary=norm(place.name)===primaryName;
    const location={...place,venue_reference:place.venue_reference ?? (primary ? item.venue_reference : undefined),
      reported_point:place.reported_point ?? (primary ? item.reported_point : undefined)};
    const part:Expanded={...item,venue:place.name,venues:[location],family,parentVenue,
      venue_reference:location.venue_reference,reported_point:location.reported_point};
    const slots=shows.filter(p=>p.venue ? norm(p.venue)===norm(place.name) : venues.length===1);
    if (shows.length<2 || !slots.length) return [part];
    return slots.map(slot=>({...part,date:day(slot.start_at),
      end_date:slot.end_at ? day(slot.end_at) : undefined,start_at:slot.start_at,end_at:slot.end_at}));
  });
}

// Keep unassigned evidence in the receipt only. Never broadcast one rule
// across a list of venues or performances, even if they share a date.
function expandItem(item:Item):Expanded[] {
  const {hourRules, ...base} = item;
  const parts = splitItem(base);
  if (!hourRules || parts.some(p => (p.venues?.length ?? 0) > 1)) return parts;
  const multipleVenues = new Set(parts.map(p => norm(p.venue))).size > 1;
  for (const rule of hourRules) {
    if (multipleVenues && !rule.venue) continue;
    const targets = parts.filter(p =>
      (!rule.venue || norm(rule.venue) === norm(p.venue)) &&
      (!rule.performanceStart || (p.start_at && Date.parse(rule.performanceStart) === Date.parse(p.start_at))));
    if (targets.length !== 1) continue;
    const target = targets[0];
    const c = rule.condition;
    const end = target.end_date ?? target.date;
    if (c.kind === "date" && (c.date < target.date || c.date > end)) continue;
    if (c.kind === "range" && (c.endDate < target.date || c.startDate > end)) continue;
    (target.hourRules ??= []).push(rule);
  }
  return parts;
}

export function expand(files: Receipt[]) {
  return files.map(file => ({...file,items:file.items.flatMap(reviewedItem).flatMap(expandItem)}));
}

function terms(values: string[], name: string, limit: number) {
  const seen = new Set([norm(name)]);
  return values.map(v=>v.normalize("NFKC").trim()).filter(v=>{
    const key = norm(v);
    if (!key || seen.has(key) || v.length > limit || /[\p{Cc}@]|https?:|www\./iu.test(v)) return false;
    seen.add(key);
    return true;
  }).slice(0,8);
}

type Collected = ReturnType<typeof collect>["rows"][number];
export type Occurrence = MapRow & {eventId:string; occurrenceId:string; hourRules?:Item["hourRules"]};

export function projectRows(rows: Collected[]): Occurrence[] {
  // Only explicit venue lists can link distinct venues. A revised list
  // sharing an exact occurrence extends the same group across snapshots.
  const parents=new Map<string,string>();
  function root(id:string) {
    while (parents.has(id)) id=parents.get(id)!;
    return id;
  }
  const keys=rows.map(({item,evidence})=>{
    const key=digest([norm(item.name),item.date,item.end_date??item.date,norm(item.venue)]);
    for (const source of evidence as Expanded[]) {
      if (!source.family) continue;
      const a=root(key), b=root(source.family);
      if (a!==b) parents.set(a>b?a:b,a>b?b:a);
    }
    return key;
  });
  return rows.flatMap(({item,evidence,rings,labels,sources},i)=>{
    if (!rings.length) return [];
    const {name,venue,date,end_date,start_at,end_at,category} = item;
    const eventId=root(keys[i]);
    const occurrenceId = digest([keys[i],start_at ? Date.parse(start_at) : null]);
    for (const e of evidence) for (const v of e.venues ?? []) if (v.source_url) sources.add(v.source_url);
    const aliases = terms(evidence.map(e=>e.name),name,80);
    const keywords = evidence.some(e=>e.keywords !== undefined)
      ? terms(evidence.flatMap(e=>e.keywords ?? []),name,24) : undefined;
    return [{
      eventId,occurrenceId,aliases,keywords,
      hourRules: evidence.flatMap(e => e.hourRules ?? []),
      item:{name,venue,date,end_date,start_at,end_at,category,conditions:{admission:item.conditions?.admission}},
      rings,labels,sources:[...sources].sort(),
    }];
  });
}
