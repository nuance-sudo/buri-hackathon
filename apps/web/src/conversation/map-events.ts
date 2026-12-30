import { useApiRequest, usePreviewAuth } from "../api/client.js";
import type { Feed } from "../../../../src/events/intake.js";
import { createContext, useEffect, useState } from "react";
import { eventAreas, sanno, type AreaSummary } from "../pulse/event-areas.js";
import { collect } from "../pulse/event-intake.js";
import type { Position } from "../pulse/geometry.js";
const empty: Schedule = [];
export type Schedule = Array<Omit<Feed["rows"][number], "sources"> & {sources: Set<string>}>;

export function useEventSchedule() {
  const [rows, setRows] = useState(localSchedule);
  const request = useApiRequest();
  const auth = usePreviewAuth();
  const enabled = import.meta.env.VITE_TEAM_PREVIEW === "true" &&
    import.meta.env.VITE_PUBLIC_SITE !== "true" && import.meta.env.VITE_EVENT_AREAS === "true" &&
    !!auth && !auth.guest;
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let previous: string | undefined;
    async function refresh() {
      try {
        const {result} = await request<Feed>("event-areas", undefined, controller.signal);
        if (result.version === 1 && !controller.signal.aborted) {
          const serialized = JSON.stringify(result.rows);
          if (serialized !== previous) {
            setRows(result.rows.map(row => ({...row, sources: new Set(row.sources)})));
            previous = serialized;
          }
        }
      } catch {
        // Keep the last successful overlay. Pedestrian data loads independently.
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 15 * 60_000);
      }
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [enabled, request]);
  return [enabled || import.meta.env.DEV ? rows : empty, setRows] as const;
}
export const MapDates = createContext<{
  rows: Schedule;
  date?: string;
  show(day?:string):void;
  load?(rows:Schedule):void;
}>({rows:[],show(){}});
export function localSchedule(): Schedule {
  const json = document.getElementById("local-events")?.textContent;
  return json ? collect(JSON.parse(json)).rows : [];
}
export function onDate(rows: Schedule, day:string) {
  return rows.filter(({item})=>item.date<=day && day<=(item.end_date ?? item.date));
}
export function dayAreas(rows:Schedule, day:string) {
  const groups = new Map<string,{ring:Position[]; summaries:AreaSummary[]}>();
  function add(ring:Position[], detail:AreaSummary) {
    const key = JSON.stringify(ring);
    const group = groups.get(key) ?? {ring,summaries:[] as AreaSummary[]};
    const prior = group.summaries.find(e=>e.name===detail.name && e.start===detail.start && e.startAt===detail.startAt);
    if(prior) prior.sources=[...new Set([...prior.sources,...detail.sources])];
    else group.summaries.push(detail);
    groups.set(key,group);
  }
  for(const {item,rings,labels,sources} of onDate(rows,day)){
    rings.forEach((ring,i)=>add(ring,{
      name:item.name, venue:labels[i] ?? item.venue,
      start:item.date,end:item.end_date,startAt:item.start_at,endAt:item.end_at,
      category:item.category,admission:item.conditions?.admission,sources:[...sources]
    }));
  }
  for(const {event,ring} of eventAreas(day)) {
    add(ring,{name:event.name,venue:ring===sanno?"日枝神社・総曲輪周辺":
      ["城彩","グルーヴ"].includes(event.label)?"富山城址公園":
      ["環水花火","BS富山"].includes(event.label)?"富岩運河環水公園":"グランドプラザ",
      start:event.dates[0],end:event.dates.at(-1),sources:[event.source]});
  }
  return Array.from(groups.values(),({ring,summaries})=>{
    const label=eventAreas(day).find(e=>e.ring===ring)?.event.label ?? summaries[0].venue;
    return {ring,summaries,event:{name:summaries.map(e=>e.name).join(" ／ "),label:label+(summaries.length>1?" · "+summaries.length+"件":"")}};
  });
}

// Include months wholly inside a long event, even with no measurements.
export function eventMonths(rows:Schedule) {
  const months = new Set<string>();
  for(const {item} of rows){
    const last = (item.end_date ?? item.date).slice(0,7);
    let month = item.date.slice(0,7);
    while(month<=last){
      months.add(month+"-01");
      const [y,m]=month.split("-").map(Number);
      month=m===12 ? String(y+1).padStart(4,"0")+"-01" : month.slice(0,5)+String(m+1).padStart(2,"0");
      if(month.length!==7) break;
    }
  }
  return [...months];
}
