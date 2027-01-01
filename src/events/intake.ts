import type { HourRule } from "./hour-rules.js";
import { straightLineRing } from "./ring.js";

type Position = [number, number];
export const sanno: Position[] = [
  [137.2124, 36.6901], [137.2126, 36.6890], [137.2135, 36.6868],
  [137.2151, 36.6868], [137.2165, 36.6890], [137.2165, 36.6900],
  [137.2124, 36.6901],
];

type Point = { longitude: number; latitude: number };
type Place = { name: string; source_url?: string; venue_reference?: Point | null; reported_point?: Point | null };
export type Item = Place & {
  hourRules?: HourRule[];
  programme?: {kind:string;venue?:string;start_at:string;end_at?:string}[];
  keywords?: string[];
  category?:string; conditions?:{admission?:"free"|"paid"|"mixed"};
  date: string; end_date?: string; start_at?: string; end_at?: string; event_status: string;
  previous_date?: string; previous_venue?: string;
  venue: string; venues?: Place[]; source_url: string;
};
export type Receipt = { version?: number; fetched_at?: string; run_id: string; discovered_by: string; status: string; items: Item[] };
export const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s・　]/gu, "");
// Broad district anchors from the prototype calendar and district survey. Never snap to a camera.
const places: [RegExp, Position, number][] = [
  [/グランドプラザ|grandplaza/, [137.214615,36.689072],80],
  [/城址公園/, [137.21228,36.692028],175],
  [/環水公園/, [137.21376,36.708549],220],
  [/富山国際会議場/, [137.210956,36.6915245],85],
  [/富山市民プラザ/, [137.211365,36.690559],75],
  [/大手モール/, [137.211533,36.691013],130],
  // Building centres from data/map-lab/pulse.json.gz and district/survey-template.csv.
  [/富山市ガラス美術館/, [137.215097,36.68839],78],
  [/富山大和/, [137.213086,36.689396],82],
  [/富山市郷土博物館/, [137.211496,36.692752],78],
  [/anaクラウンプラザホテル富山/, [137.211939,36.691572],70],
  [/sogawabase/, [137.215172,36.689828],70],
  [/オーバードホール/, [137.213221,36.703456],95],
  [/富山県民会館/, [137.212406,36.695486],85],
  [/マリエとやま/, [137.214111,36.700369],75],
  [/マルート|maroot/, [137.211799,36.70129],85],
  // Approximate plaza and shopping street extents, not building pins.
  [/富山駅南口広場/, [137.2129,36.70085],90],
  [/富山駅北口広場/, [137.2138,36.70261],90],
  [/和光ビル/, [137.21445,36.68953],95],
  [/富山駅南北自由通路/, [137.213071,36.70125],80],
  [/富山駅|とやマルシェ/, [137.213071,36.70125],200],
  [/総曲輪/, [137.214615,36.689072],180],
];
export function venuePoint(name:string) {
  const found=places.find(([re])=>re.source.split("|").includes(norm(name)));
  return found && found[2]<=100 ? found[1] : undefined;
}
function area(place: Place) {
  for (const point of [place.venue_reference, place.reported_point]) {
    if (point && Number.isFinite(point.longitude) && Number.isFinite(point.latitude)
        && Math.abs(point.longitude-137.214)<0.06 && Math.abs(point.latitude-36.698)<0.06) {
      const radius = places.find(([re]) => re.test(norm(place.name)))?.[2] ?? 90;
      return straightLineRing([point.longitude, point.latitude], radius);
    }
  }
  const found = places.find(([re]) => re.test(norm(place.name)));
  return found && straightLineRing(found[1],found[2]);
}
const validDate = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) &&
  Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10) === day;

export type MapRow = {
  eventId?: string; occurrenceId?: string; aliases?: string[]; keywords?: string[];
  item: Pick<Item, "name" | "venue" | "date" | "end_date" | "start_at" | "end_at" | "category" | "conditions">;
  rings: Position[][];
  labels: string[];
  sources: string[];
};
export type Feed = {version: 1; rows: MapRow[]};

export function collect(files: Receipt[]) {
  const totals = { x:0, web:0, skipped:0, merged:0, partial:0 };
  const events = new Map<string,{item:Item; evidence:Item[]; sources:Set<string>; rings:Position[][]; labels:string[]}>();
  const accepted: Item[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (!file || !/^(?!test-)[a-zA-Z0-9_-]{1,80}$/.test(file.run_id ?? "") || !["grok-x","grok-web"].includes(file.discovered_by) ||
        !Array.isArray(file.items) || !["success","partial","failed"].includes(file.status))
      throw Error("対象の収集データではありません");
    const batch = JSON.stringify([file.discovered_by,file.items,file.status]);
    if (seen.has(batch)) continue;
    seen.add(batch);
    if (file.status !== "success") totals.partial++;
    if (file.status === "failed") continue;
    totals[file.discovered_by==="grok-x"?"x":"web"] += file.items.length;
    for (const item of file.items) {
      if (!validDate(item?.date) || typeof item.name !== "string" || !item.name.trim() ||
          typeof item.venue !== "string" || !item.venue.trim() ||
          !["scheduled","changed"].includes(item.event_status) ||
          (item.end_date && (!validDate(item.end_date) || item.end_date<item.date))) {
        totals.skipped++;
        continue;
      }
      accepted.push(item);
    }
  }
  const identity = (item: Item) => {
    const title = norm(item.name);
    const hotel = norm(item.venue) === "anaクラウンプラザホテル富山" && item.date.endsWith("-01-01")
      && title.includes("振る舞い酒") && title.includes("餅つき");
    return JSON.stringify([hotel ? "元旦振る舞い酒・餅つき" : title,item.date,item.end_date||item.date,norm(item.venue)]);
  };
  const times = new Map<string,Set<number>>();
  for (const item of accepted) {
    if (!item.start_at) continue;
    const key = identity(item);
    const set = times.get(key) ?? new Set<number>();
    set.add(Date.parse(item.start_at));
    times.set(key,set);
  }
  for (const item of accepted) {
      const id = identity(item);
      const slots = times.get(id);
      const start = item.start_at ? Date.parse(item.start_at) : slots?.size === 1 ? [...slots][0] : null;
      const key = JSON.stringify([id, start]);
      const match = events.get(key);
      const row = match ?? {item,evidence:[] as Item[],sources:new Set<string>(),rings:[] as Position[][],labels:[] as string[]};
      row.evidence.push(item);
      if (match) {
        totals.merged++;
        if (!row.item.start_at && item.start_at) row.item = item;
      }
      if (/^https?:\/\//i.test(item.source_url)) row.sources.add(item.source_url);
      function add(ring: Position[] | undefined, label:string) {
        if (!ring || row.rings.some(r=>r[0][0]===ring[0][0] && r[0][1]===ring[0][1])) return;
        row.rings.push(ring);
        row.labels.push(label);
      }
      if (/山王(まつり|祭)/.test(item.name)) add(sanno,item.venue);
      else {
        for (const place of item.venues ?? []) add(area(place),place.name);
        if (!row.rings.length) add(area({...item,name:item.venue}),item.venue);
      }
      events.set(key,row);
  }
  const rows = [...events.values()].sort((a,b)=>a.item.date.localeCompare(b.item.date));
  return {totals, rows};
}
