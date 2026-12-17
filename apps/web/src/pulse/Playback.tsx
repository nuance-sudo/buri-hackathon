import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { advance, defaultDuration, durations, loopDuration, timeText, type Duration, type PlaybackMode } from "./clock.js";
import { Icon } from "./ui.js";
import "./playback.css";

interface Clock {
  seconds: number;
  animationMs: number;
  render?: () => void;
  renderTime?: () => void;
}

export function usePlayback(initial: number, first: number, reduced: boolean) {
  const [clock] = useState<Clock>(() => ({ seconds: initial * 3600, animationMs: 0 }));
  const [hour, setHour] = useState(initial);
  const [duration, setDuration] = useState<Duration>(defaultDuration);
  const [mode, setMode] = useState<PlaybackMode>(reduced ? "paused" : "playing");
  const seek = (value: number) => {
    clock.seconds = value * 3600;
    clock.renderTime?.();
    setHour(value);
    if (value === hour) clock.render?.();
  };
  useLayoutEffect(() => {
    if (mode === "paused") return;
    let last = performance.now(), id = 0;
    const reset = () => { last = performance.now(); };
    const tick = (now: number) => {
      id = requestAnimationFrame(tick);
      const ms = now - last;
      if (ms < 1000 / 30) return;
      last = now;
      if (document.hidden) return;
      const previous = Math.floor(clock.seconds / 3600);
      clock.seconds = advance(clock.seconds, ms, mode, first, duration);
      clock.animationMs += ms;
      clock.renderTime?.();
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
  }, [clock, mode, first, duration]);
  return { hour, seek, clock, first, duration, setDuration, mode, setMode };
}

export const Playback = createContext<ReturnType<typeof usePlayback> | null>(null);

export function PlaybackControls() {
  const { mode, setMode, duration, setDuration, clock, first } = useContext(Playback)!;
  const playing = mode === "playing";
  const time = useRef<HTMLOutputElement>(null);
  useLayoutEffect(() => {
    const renderTime = () => {
      const text = timeText(clock.seconds);
      if (time.current && time.current.textContent !== text) time.current.textContent = text;
    };
    clock.renderTime = renderTime;
    renderTime();
    return () => { delete clock.renderTime; };
  }, [clock]);
  const defaultMinutes = loopDuration(first, "realistic") / 60;
  return <div className="playback-controls">
    <button type="button" className="icon-button" aria-label={playing ? "停止" : "再生"}
      onClick={() => setMode(playing ? "paused" : "playing")}>
      <Icon name={playing ? "pause" : "play"} />
    </button>
    <output className="playback-clock" aria-label="地図の時刻 JST" aria-live="off" ref={time} />
    <select className="loop-speed" aria-label="再生速度（選択範囲の一周時間）" title="選択範囲の一周時間"
      value={duration} onChange={e => setDuration(e.target.value === "realistic" ? "realistic" : Number(e.target.value) as Duration)}>
      {durations.map(n => <option key={n} value={n}>
        {n === "realistic" ? `1周 ${defaultMinutes}分` : `1周 ${n}秒`}
      </option>)}
    </select>
  </div>;
}
