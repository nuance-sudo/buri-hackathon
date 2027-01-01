import { useApiRequest, usePreviewAuth } from "../api/client.js";
import { z } from "zod";
import type { Feed } from "../../../../src/events/intake.js";
import { createContext, useEffect, useRef, useState } from "react";
import { eventAreas, sanno, type AreaSummary } from "../pulse/event-areas.js";
import { collect } from "../pulse/event-intake.js";
import type { Position } from "../pulse/geometry.js";
const empty: Schedule = [];
const PUBLIC_EVENTS_URL = "/assets/map-events.json";
const REFRESH_INTERVAL_MS = 15 * 60_000;
export type Schedule = Array<Omit<Feed["rows"][number], "sources"> & {sources: Set<string>}>;

const optionalTime = z.iso.datetime({offset:true}).nullish().transform(t => t ?? undefined);
export const mapFeed = z.object({
  version: z.literal(1),
  rows: z.array(z.object({
    eventId: z.string().min(1).optional(),
    occurrenceId: z.string().min(1).optional(),
    aliases: z.array(z.string().min(1)).optional(),
    keywords: z.array(z.string().min(1)).optional(),
    item: z.object({
      name: z.string().min(1), venue: z.string().min(1),
      date: z.iso.date(), end_date: z.iso.date().optional(),
      start_at: optionalTime, end_at: optionalTime, category: z.string().optional(),
      conditions: z.object({admission: z.enum(["free","paid","mixed"]).optional()}).optional(),
    }).refine(item => !item.end_date || item.date <= item.end_date),
    rings: z.array(z.array(z.tuple([z.number(), z.number()])).min(4)).min(1),
    labels: z.array(z.string()), sources: z.array(z.string()),
  })),
});

export function useEventSchedule() {
  const [rows, setRows] = useState(localSchedule);
  const apiLoadedRef = useRef(false);
  const request = useApiRequest();
  const auth = usePreviewAuth();
  const publicSite = import.meta.env.VITE_PUBLIC_SITE === "true";
  const eventAreasEnabled = import.meta.env.VITE_EVENT_AREAS === "true";
  const publicApiEnabled = publicSite && eventAreasEnabled && !!auth;
  const apiEnabled = import.meta.env.VITE_TEAM_PREVIEW === "true" &&
    !publicSite && eventAreasEnabled && !!auth && !auth.guest;
  const mode = publicApiEnabled ? "public-api" : publicSite ? "public" : apiEnabled ? "api" : "off";
  const apiRequest = mode === "api" || mode === "public-api" ? request : undefined;
  useEffect(() => {
    if (mode !== "public-api") apiLoadedRef.current = false;
    if (mode === "off") return;
    const controller = new AbortController();
    let timer: number | undefined;
    let previous: string | undefined;
    async function fetchPublic() {
      const response = await fetch(PUBLIC_EVENTS_URL, {
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal: controller.signal,
      });
      if (!response.ok) return undefined;
      return mapFeed.parse(await response.json());
    }
    async function refresh() {
      try {
        let feed: ReturnType<typeof mapFeed.parse> | undefined;
        if (mode === "public") {
          feed = await fetchPublic();
        } else {
          if (apiRequest) {
            try {
              const response = await apiRequest<Feed>("event-areas", undefined, controller.signal);
              const parsed = mapFeed.parse(response?.result);
              if (!controller.signal.aborted) {
                feed = parsed;
                if (mode === "public-api") apiLoadedRef.current = true;
              }
            } catch {
              // Fall back to static JSON in public mode before first API success.
            }
          }
          if (!feed && mode === "public-api" && !apiLoadedRef.current && !controller.signal.aborted) {
            feed = await fetchPublic();
          }
        }
        if (feed && !controller.signal.aborted) {
          const serialized = JSON.stringify(feed.rows);
          if (serialized !== previous) {
            setRows(feed.rows.map(row => ({...row, sources: new Set(row.sources)})));
            previous = serialized;
          }
        }
      } catch {
        // Keep the last successful overlay. Pedestrian data loads independently.
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, REFRESH_INTERVAL_MS);
      }
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [mode, apiRequest]);
  return [mode !== "off" || import.meta.env.DEV ? rows : empty, setRows] as const;
}
export const MapDates = createContext<{
  rows: Schedule;
  date?: string;
  dialogue?:{current:{revision:number;topic:import("./event-dialogue.js").Topic}|undefined};
  nearbyRequest?:{current:boolean};
  show(day?:string,focus?:import("../pulse/event-areas.js").AreaFocus):void;
  load?(rows:Schedule):void;
}>({rows:[],show(){}});
export function localSchedule(): Schedule {
  const json = document.getElementById("local-events")?.textContent;
  return json ? collect(JSON.parse(json)).rows : [];
}
export function onDate(rows: Schedule, day:string) {
  return rows.filter(({item})=>item.date<=day && day<=(item.end_date ?? item.date));
}
export function dayAreas(rows:Schedule, day:string, includeHistory=true) {
  const groups = new Map<string,{ring:Position[]; summaries:AreaSummary[]}>();
  function add(ring:Position[], detail:AreaSummary) {
    const key = JSON.stringify(ring);
    const group = groups.get(key) ?? {ring,summaries:[] as AreaSummary[]};
    const prior = group.summaries.find(e=>e.occurrenceId || detail.occurrenceId
      ? e.occurrenceId===detail.occurrenceId
      : e.name===detail.name && e.start===detail.start && e.startAt===detail.startAt);
    if(prior) prior.sources=[...new Set([...prior.sources,...detail.sources])];
    else group.summaries.push(detail);
    groups.set(key,group);
  }
  for(const {item,rings,labels,sources,eventId,occurrenceId} of onDate(rows,day)){
    rings.forEach((ring,i)=>add(ring,{
      ...(eventId && {eventId}), ...(occurrenceId && {occurrenceId}),
      name:item.name, venue:labels[i] ?? item.venue,
      start:item.date,end:item.end_date,startAt:item.start_at,endAt:item.end_at,
      category:item.category,admission:item.conditions?.admission,sources:[...sources]
    }));
  }
  for(const {event,ring} of includeHistory ? eventAreas(day) : []) {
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
