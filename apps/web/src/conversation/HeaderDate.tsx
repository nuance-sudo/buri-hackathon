import { Playback } from "../pulse/Playback.js";
import { MapDates, onDate } from "./map-events.js";
import { createContext, useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isIsoDate } from "../../../../src/contracts/dates.js";
import { CalendarPicker } from "./AssistFilters.js";
import type { SharedSelection as Plan } from "./selection-state.js";
import type { DemoData } from "./snapshot.js";
import "./header-date.css";

export const DateHost = createContext<HTMLDivElement | null>(null);

type Props = {
  data: DemoData;
  plan: Plan;
  preview?: Plan;
  rangeStart?: string;
  requested?: boolean;
  autoHideKey?: string;
  pause?(): void;
  dismiss?(): void;
  change(next:Plan): void;
  day(date:string): void;
};

// The header owns the only calendar surface. Keep the callbacks in the panel
// that knows how to apply a draft, without copying its state into the map.
export function HeaderDate({data,plan,preview,rangeStart,requested,autoHideKey,pause,dismiss,change,day}:Props) {
  const host = useContext(DateHost);
  const playback = useContext(Playback);
  const [manual,setManual] = useState(false);
  const [typed,setTyped] = useState<string>();
  const button = useRef<HTMLButtonElement>(null);
  const open = requested ?? manual;
  const events = useContext(MapDates);
  const p = events.date ? {...plan,date:events.date,forecast:false,assistDates:undefined,assistEvent:undefined} : preview ?? plan;
  function select(date:string, apply:()=>void) {
    if (!data.calendar.observed.has(date) && !data.calendar.predicted.has(date) && onDate(events.rows,date).length) {
      events.show(date);
    } else {
      events.show(undefined);
      apply();
    }
  }
  function close() {
    setManual(false);
    dismiss?.();
  }
  // Only a passive suggestion expires. Focus and hover each restart the
  // grace period on departure. A deliberate selection disables expiry.
  const hidePreview = useEffectEvent(close);
  useEffect(()=>{
    if (!host || !open || !autoHideKey) return;
    const root = host;
    let timer:number|undefined;
    let hovering = root.matches(":hover");
    function stop() { window.clearTimeout(timer); }
    function arm() {
      stop();
      if (!hovering && !root.contains(document.activeElement)) {
        timer = window.setTimeout(()=>hidePreview(),4000);
      }
    }
    function enter(e:PointerEvent) {
      if (e.pointerType!=="touch") { hovering=true; stop(); }
    }
    function leave() { hovering=false; arm(); }
    function blur(e:FocusEvent) {
      if (!root.contains(e.relatedTarget as Node | null)) arm();
    }
    root.addEventListener("pointerenter",enter);
    root.addEventListener("pointerleave",leave);
    root.addEventListener("focusin",stop);
    root.addEventListener("focusout",blur);
    arm();
    return ()=>{
      stop();
      root.removeEventListener("pointerenter",enter);
      root.removeEventListener("pointerleave",leave);
      root.removeEventListener("focusin",stop);
      root.removeEventListener("focusout",blur);
    };
  },[host,open,autoHideKey]);
  useEffect(()=>{
    if (!host || !open) return;
    function outside(e:MouseEvent) {
      const target = e.target;
      if (!(target instanceof Element) || host?.contains(target) ||
          target.closest('[aria-controls="map-date-picker"],.as-input')) return;
      close();
    }
    function escape(e:KeyboardEvent) {
      if (e.key!=="Escape" || e.isComposing) return;
      e.stopImmediatePropagation();
      close();
      if (host?.contains(document.activeElement)) button.current?.focus();
    }
    document.addEventListener("click",outside,true);
    window.addEventListener("keydown",escape,true);
    return ()=>{
      document.removeEventListener("click",outside,true);
      window.removeEventListener("keydown",escape,true);
    };
  },[host,open,dismiss]);
  if (!host) return null;
  const show = () => { playback?.setMode("paused"); pause?.(); setManual(true); };
  return createPortal(<>
    <div className="date-trigger" data-open={open}>
      <input aria-label="表示日" value={typed ?? events.date ?? plan.date} placeholder="YYYY-MM-DD" maxLength={10}
        onClick={show} onBlur={()=>setTyped(undefined)}
        onKeyDown={e=>{if(e.key==="ArrowDown" || e.key==="Enter"){e.preventDefault();show();}}}
        onChange={e=>{
          const value = e.target.value;
          if (!isIsoDate(value)) {setTyped(value);return;}
          setTyped(undefined);close();select(value,()=>day(value));
        }}/>
      <button ref={button} type="button" aria-label="カレンダー" aria-expanded={open}
        aria-controls="map-date-picker" onClick={()=>open ? close() : show()}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18M8 15h2m4 0h2"/>
        </svg>
      </button>
    </div>
    {open && <div id="map-date-picker" role="dialog" aria-label="地図のカレンダー"
      onClickCapture={pause} onPointerDownCapture={pause} onKeyDownCapture={e=>{if (e.key!=="Tab") pause?.();}}>
      <CalendarPicker data={data} calendar={data.calendar} p={p} picker="date" rangeStart={rangeStart}
        key={[p.date,p.forecast,p.assistDates?.join(),p.assistEvent,rangeStart].join("/")}
        change={next=>select(next.date,()=>change(next))} close={close}/>
    </div>}
  </>,host);
}
