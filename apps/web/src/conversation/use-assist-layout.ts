import { useEffect, useRef, useState } from "react";
import { parseLayoutReply, type Layout, type LayoutRequest } from "../../../../src/conversation/assist-b.js";
import { analysisTurn, type LastAnalysis } from "./assist-context.js";
import type { SharedSelection } from "./selection-state.js";

export type ChooseLayout = (body: LayoutRequest, signal: AbortSignal, requestRoute?: string) => Promise<Layout>;
export type LayoutPhase = "idle" | "scheduled" | "sending" | "done" | "error";

export const AI_AUTO_SEND_DELAY_MS = 800;

// Correlation is local to this page and is never sent to the model.
let layoutSequence = 0;

// One job per edit, independent of unrelated renders or the parent's data loader.
export function useAssistLayout(send: ChooseLayout | undefined, plan: SharedSelection) {
  const on = !!send;
  const responses = on && import.meta.env.VITE_ASSIST_RESPONSES_ENABLED === "true";
  const last = useRef<LastAnalysis | undefined>(undefined);
  const forget = () => { last.current = undefined; };
  useEffect(() => { forget(); },[plan.revision,plan.version,on]);
  const turn = (text:string) => analysisTurn(text,plan,last.current);
  const [job, start] = useState<{body: LayoutRequest; turn:ReturnType<typeof analysisTurn>; revision: number; at: number; route: string; delayMs: number}>();
  const [phase, setPhase] = useState<LayoutPhase>("idle");
  const [reply, receive] = useState<Layout>();
  const [failure, fail] = useState("");
  const active = useRef<AbortController | undefined>(undefined);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);
  const latest = useRef(send);
  useEffect(() => { latest.current = send; },[send]);
  function cancelPending() {
    generation.current += 1;
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
    active.current?.abort();
    active.current = undefined;
  }
  function reset() {
    cancelPending();
    start(undefined); setPhase("idle"); receive(undefined); fail("");
  }
  function request(text: string, assess = false, delayMs = AI_AUTO_SEND_DELAY_MS) {
    reset();
    if (!send || !text.trim()) return;
    const current = plan.view === "home" || (!plan.places.length && plan.view !== "rank") ? "none" : plan.view === "rank" ? "rank"
      : plan.view === "compare" ? "compare" : plan.metric === "peak" ? "peak" : "single";
    const currentTurn = turn(text);
    setPhase(delayMs > 0 ? "scheduled" : "sending");
    start({turn:currentTurn,body:{assistB:true,phase:"submit",text,current,multiple:!!plan.assistDates?.length,
      ...(assess && {answerability:true as const}),
      ...(assess && responses && {context:currentTurn.context,responses:"include_clarify" as const})},
      revision:plan.revision,at:performance.now(),route:"request:layout-"+(++layoutSequence),delayMs});
  }
  useEffect(() => {
    if (!on || !job || job.revision !== plan.revision) { reset(); return; }
    const token = ++generation.current;
    const ctrl = new AbortController();
    active.current = ctrl;
    const sendNow = async () => {
      timerRef.current = undefined;
      if (ctrl.signal.aborted || generation.current !== token) return;
      setPhase("sending");
      try {
        const result = await latest.current!(job.body,ctrl.signal,job.route);
        if (!ctrl.signal.aborted && generation.current === token) {
          receive(parseLayoutReply(job.body,result));
          setPhase("done");
        }
      } catch (e) {
        if (!ctrl.signal.aborted && generation.current === token) {
          fail(e instanceof Error && ["DailyLimit","TrialEnded"].includes(e.name)
            ? "AIの利用枠に達しました。" : "画面を選べませんでした。");
          setPhase("error");
        }
      }
    };
    if (job.delayMs <= 0) {
      void sendNow();
    } else {
      timerRef.current = setTimeout(() => { void sendNow(); }, job.delayMs);
    }
    return () => {
      generation.current += 1;
      if (timerRef.current !== undefined) {
        clearTimeout(timerRef.current);
        timerRef.current = undefined;
      }
      ctrl.abort();
      if (active.current === ctrl) active.current = undefined;
    };
  }, [job,on,plan.revision]);
  return {
    on, responses, request, forget, turn, activeTurn:job?.turn,
    remember:(value?:LastAnalysis)=>{last.current=value;},
    reset, failure, reply, at:job?.at, route:job?.route,
    phase, active: phase !== "idle", scheduled: phase === "scheduled", sending: phase === "sending",
  };
}
