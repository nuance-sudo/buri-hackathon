import { useEffect, useRef, useState } from "react";
import { layoutReply, type Layout, type LayoutRequest } from "../../../../src/conversation/assist-b.js";
import type { LayoutMode } from "./assist-draft.js";
import type { SharedSelection } from "./selection-state.js";

export type ChooseLayout = (body: LayoutRequest, signal: AbortSignal) => Promise<Layout>;

// One job per edit, independent of unrelated renders or the parent's data loader.
export function useAssistLayout(send: ChooseLayout | undefined, plan: SharedSelection) {
  const [selected, select] = useState<LayoutMode>("local");
  const mode = send ? selected : "local";
  const on = mode !== "local";
  const [job, start] = useState<{body: LayoutRequest; revision: number; at: number}>();
  const [reply, receive] = useState<Layout>();
  const [failure, fail] = useState("");
  const active = useRef<AbortController | undefined>(undefined);
  const latest = useRef(send);
  useEffect(() => { latest.current = send; },[send]);
  function reset() {
    active.current?.abort();
    start(undefined); receive(undefined); fail("");
  }
  function request(text: string) {
    reset();
    if (!send || !text.trim()) return;
    const current = plan.view === "home" || (!plan.places.length && plan.view !== "rank") ? "none" : plan.view === "rank" ? "rank"
      : plan.view === "compare" ? "compare" : plan.metric === "peak" ? "peak" : "single";
    start({body:{assistB:true,phase:"submit",text,current,multiple:!!plan.assistDates?.length},
      revision:plan.revision,at:performance.now()});
  }
  useEffect(() => {
    if (!on || !job || job.revision !== plan.revision) { reset(); return; }
    const ctrl = new AbortController();
    active.current = ctrl;
    const timer = setTimeout(async () => {
      try {
        const result = await latest.current!(job.body,ctrl.signal);
        if (!ctrl.signal.aborted) receive(layoutReply.parse(result));
      } catch (e) {
        if (!ctrl.signal.aborted) fail(e instanceof Error && ["DailyLimit","TrialEnded"].includes(e.name)
          ? "AIの利用枠に達しました。" : "画面を選べませんでした。");
      }
    },300);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [job,on,plan.revision]);
  return {on, mode, select, request, reset, failure, reply, at:job?.at};
}
