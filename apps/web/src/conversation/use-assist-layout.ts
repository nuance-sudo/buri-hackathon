import { useEffect, useRef, useState } from "react";
import { parseLayoutReply, type Layout, type LayoutRequest } from "../../../../src/conversation/assist-b.js";
import { analysisTurn, type LastAnalysis } from "./assist-context.js";
import type { LayoutMode } from "./assist-draft.js";
import type { SharedSelection } from "./selection-state.js";

export type ChooseLayout = (body: LayoutRequest, signal: AbortSignal, requestRoute?: string) => Promise<Layout>;

// Correlation is local to this page and is never sent to the model.
let layoutSequence = 0;

// One job per edit, independent of unrelated renders or the parent's data loader.
export function useAssistLayout(send: ChooseLayout | undefined, plan: SharedSelection) {
  const [selected, select] = useState<LayoutMode>("local");
  const mode = send ? selected : "local";
  const on = mode !== "local";
  const last = useRef<LastAnalysis | undefined>(undefined);
  const forget = () => { last.current = undefined; };
  useEffect(() => { forget(); },[plan.revision,plan.version,mode]);
  const turn = (text:string) => analysisTurn(text,plan,last.current);
  const [job, start] = useState<{body: LayoutRequest; turn:ReturnType<typeof analysisTurn>; revision: number; at: number; route: string}>();
  const [reply, receive] = useState<Layout>();
  const [failure, fail] = useState("");
  const active = useRef<AbortController | undefined>(undefined);
  const latest = useRef(send);
  useEffect(() => { latest.current = send; },[send]);
  function reset() {
    active.current?.abort();
    start(undefined); receive(undefined); fail("");
  }
  function request(text: string, assess = false) {
    reset();
    if (!send || !text.trim()) return;
    const current = plan.view === "home" || (!plan.places.length && plan.view !== "rank") ? "none" : plan.view === "rank" ? "rank"
      : plan.view === "compare" ? "compare" : plan.metric === "peak" ? "peak" : "single";
    const currentTurn = turn(text);
    start({turn:currentTurn,body:{assistB:true,phase:"submit",text,current,multiple:!!plan.assistDates?.length,
      ...(assess && {context:currentTurn.context,answerability:true as const,responses:"include_clarify" as const})},
      revision:plan.revision,at:performance.now(),route:"request:layout-"+(++layoutSequence)});
  }
  useEffect(() => {
    if (!on || !job || job.revision !== plan.revision) { reset(); return; }
    const ctrl = new AbortController();
    active.current = ctrl;
    const timer = setTimeout(async () => {
      try {
        const result = await latest.current!(job.body,ctrl.signal,job.route);
        if (!ctrl.signal.aborted) receive(parseLayoutReply(job.body,result));
      } catch (e) {
        if (!ctrl.signal.aborted) fail(e instanceof Error && ["DailyLimit","TrialEnded"].includes(e.name)
          ? "AIの利用枠に達しました。" : "画面を選べませんでした。");
      }
    },300);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [job,on,plan.revision]);
  return {on, mode, select, request, forget, turn, activeTurn:job?.turn, remember:(value?:LastAnalysis)=>{last.current=value;}, reset, failure, reply, at:job?.at, route:job?.route};
}
