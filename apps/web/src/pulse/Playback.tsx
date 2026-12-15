import { createContext, useContext, useLayoutEffect, useState } from "react";
import { advance, defaultDuration, durations, type Duration, type PlaybackMode } from "./clock.js";
import { Icon } from "./ui.js";

interface Clock {
  seconds: number;
  animationMs: number;
  render?: () => void;
}

export function usePlayback(initial: number, first: number, reduced: boolean) {
  const [clock] = useState<Clock>(() => ({ seconds: initial * 3600, animationMs: 0 }));
  const [cityActive, setCityActive] = useState(false);
  const [hour, setHour] = useState(initial);
  const [duration, setDuration] = useState<Duration>(defaultDuration);
  const [mode, setMode] = useState<PlaybackMode>(reduced ? "paused" : "fixed");
  const seek = (value: number) => {
    clock.seconds = value * 3600;
    setHour(value);
    if (value === hour) clock.render?.();
  };
  useLayoutEffect(() => {
    if (mode === "paused" || (mode === "fixed" && !cityActive)) return;
    let last = performance.now(), id = 0;
    const reset = () => { last = performance.now(); };
    const tick = (now: number) => {
      id = requestAnimationFrame(tick);
      const ms = now - last;
      if (ms < 1000 / 30) return;
      last = now;
      if (document.hidden || (mode === "fixed" && !clock.render)) return;
      const previous = Math.floor(clock.seconds / 3600);
      clock.seconds = advance(clock.seconds, ms, mode, first, duration);
      clock.animationMs += ms;
      const next = Math.floor(clock.seconds / 3600);
      if (previous !== next) setHour(next);
      else clock.render?.();
    };
    document.addEventListener("visibilitychange", reset);
    id = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener("visibilitychange", reset);
    };
  }, [clock, mode, first, duration, cityActive]);
  return { hour, seek, clock, setCityActive, duration, setDuration, mode, setMode };
}

export const Playback = createContext<ReturnType<typeof usePlayback> | null>(null);

export function PlaybackControls() {
  const { mode, setMode, duration, setDuration } = useContext(Playback)!;
  const playing = mode === "playing";
  return <>
    <button type="button" className="icon-button" aria-label={playing ? "停止" : "再生"}
      onClick={() => setMode(playing ? "paused" : "playing")}>
      <Icon name={playing ? "pause" : "play"} />
    </button>
    <select className="loop-speed" aria-label="再生速度（選択範囲の一周時間）" title="選択範囲の一周時間"
      value={duration} onChange={e => setDuration(Number(e.target.value) as Duration)}>
      {durations.map(n => <option key={n} value={n}>1周 {n}秒</option>)}
    </select>
  </>;
}
