import { useEffect, useMemo, useState } from "react";
import { toolsFor, type Router, type Candidate, type RouteInput } from "../../../../src/conversation/assist-c.js";
import { editions } from "../event-history.js";
import type { Schedule } from "./map-events.js";
import type { SharedSelection } from "./selection-state.js";
import { nameOf } from "./assist-draft.js";
import { aliases } from "./place-aliases.js";
import type { Location } from "../../../../src/contracts/models.js";

function catalog(rows:Schedule, sites:Location[]) {
  const docs=new Map<string,Candidate>();
  function add(kind:Candidate["kind"],name:string,keys:string[]=[]) {
    const id=kind+":"+name;
    if (!docs.has(id)) docs.set(id,{kind,name,aliases:keys});
  }
  for (const e of editions) add("event",e.name,[e.label]);
  for (const {item,labels} of rows) {
    add("event",item.name);
    for (const venue of [item.venue,...labels]) add("venue",venue);
  }
  for (const name of ["グランドプラザ","富岩運河環水公園","富山城址公園"]) add("venue",name);
  for (const name of ["総曲輪","西町","富山駅"]) add("area",name);
  for (const s of sites) add("observation_point",nameOf(s),aliases[Number(s.locationId)-1]?.split("|"));
  return [...docs.values()];
}

export function useAssistC(send:Router|undefined,text:string,plan:SharedSelection,rows:Schedule,sites:Location[]) {
  const docs=useMemo(()=>send ? catalog(rows,sites) : [],[send,rows,sites]);
  const job=useMemo(()=>{
    if (!send || !text.trim()) return;
    const current:RouteInput["current"]=plan.assistEvent?"event":plan.view==="home"?"none":plan.view==="compare"?"pair":"map";
    return {send,input:{text,current},docs};
  },[send,text,plan.revision,plan.version,plan.view,plan.assistEvent,docs]);
  type Job=NonNullable<typeof job>;
  const [result,set]=useState<{job:Job; reply?:Awaited<ReturnType<Router>>}>();
  const [choice,pick]=useState<{job:Job; value:Candidate|"manual"}>();
  const selected=choice?.job===job ? choice?.value : undefined;
  const manual=selected==="manual";
  useEffect(()=>{
    if (!job || manual) return;
    const ctrl=new AbortController();
    const timer=setTimeout(async()=>{
      try {
        const reply=await job.send(job.input,job.docs,ctrl.signal);
        if (!ctrl.signal.aborted) set({job,reply});
      } catch { if (!ctrl.signal.aborted) set({job}); }
    },300);
    return ()=>{ clearTimeout(timer); ctrl.abort(); };
  },[job,manual]);
  const active=!!job && !manual;
  const reply=active && result?.job===job ? result.reply : undefined;
  const route=reply?.route;
  const tools=route && job ? toolsFor(route,job.input.current) : [];
  const candidates=(reply?.ids??[]).map(i=>docs[i]).filter(d=>d && d.kind===route?.target);
  // A substring can narrow a preview, never silently commit a map change.
  const norm=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/\s/g,"");
  const literal=candidates.filter(d=>norm(d.name).length>=2 && norm(text).includes(norm(d.name)));
  const fragments=candidates.filter(d=>d.kind==="event" &&
    d.name.split(/[\s（(]+/).some(token=>norm(token).length>=3 && norm(text).includes(norm(token))));
  const hit=selected && selected!=="manual" ? selected : literal.length===1 ? literal[0] : fragments.length===1 ? fragments[0] : undefined;
  const needName=tools.includes("search_knowledge") && route?.target!=="unknown" && !hit;
  const hold=active && (!reply || tools.includes("clarify") || needName);
  return {active,hold,route,tools,hit,candidates,pending:active && result?.job!==job,
    select:(value:Candidate|"manual")=>{ if(job) pick({job,value}); }};
}
