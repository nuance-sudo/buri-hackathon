import { Playback } from "./Playback.js";
import { timeText } from "./clock.js";
import { drawWeather, type CityWeather } from "./weather.js";
import { useContext, useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import type { Map as CityMap } from "maplibre-gl";
import type { TramFeed } from "../tram/analysis.js";
import { pedestrians, schedule, service } from "./motion.js";
import type { Crowd, MotionData } from "./motion.js";
import { draw } from "./drawMotion.js";
import motionUrl from "../../../../data/map-lab/motion.json?url";

type Props = {
  crowd?: Crowd; zoomToCrowd: () => void;
  weather: CityWeather; weatherOn: boolean; setWeatherOn: (value: boolean) => void;
  map: CityMap; date: string; hour: number; show: boolean;
  feed: TramFeed; difference: boolean;
  samples: readonly { site: { locationId: string }; value: number | null }[];
};

export function CityMotion({ crowd, zoomToCrowd, weather, weatherOn, setWeatherOn, map, date, hour, samples, show, feed, difference }: Props) {
  const [data, setData] = useState<MotionData>();
  const [failed, setFailed] = useState(false);
  const { mode, setMode, clock: timer, setCityActive } = useContext(Playback)!;
  const [walk, setWalk] = useState(true);
  const clock = useRef<HTMLOutputElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(motionUrl, { signal: controller.signal }).then(async res => {
      if (!res.ok) throw new Error();
      const model: MotionData = await res.json();
      if (!model.paths || !model.patterns || !model.runs) throw new Error();
      if (!controller.signal.aborted) setData(model);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);
  const day = data && show && feed.validityStatus === "valid" && feed.date === date
    ? service(data, date, feed.uid) : null;
  const runs = useMemo(() => data ? schedule(data, day, hour) : [], [data, day, hour]);
  const people = useMemo(() => data && walk && !difference ? pedestrians(data, samples, crowd) : [], [data, walk, difference, samples, crowd]);
  const surface = useRef<CanvasRenderingContext2D | null>(null);
  const prior = useRef<{ hour: number; people: typeof people; weather: CityWeather } | null>(null);
  useLayoutEffect(() => {
    if (!data) return;
    const canvas = document.createElement("canvas");
    canvas.className = "city-motion-canvas";
    canvas.setAttribute("aria-hidden", "true");
    const ctx = canvas.getContext("2d");
    if (!ctx) { setFailed(true); return; }
    map.getCanvas().after(canvas);
    surface.current = ctx;
    setCityActive(true);
    return () => {
      surface.current = null;
      setCityActive(false);
      canvas.remove();
    };
  }, [data, map, setCityActive]);
  useLayoutEffect(() => {
    const ctx = surface.current;
    if (!ctx) return;
    const old = prior.current;
    const fade = mode === "playing" && old && old.hour !== hour ? old : null;
    prior.current = { hour, people, weather };
    const start = timer.animationMs;
    function render() {
      if (!ctx || Math.floor(timer.seconds / 3600) !== hour) return;
      const mix = fade ? Math.min(1, (timer.animationMs - start) / 350) : 1;
      draw(ctx, map, people, runs, hour, timer.animationMs, timer.seconds, fade?.people, mix);
      const { clientWidth, clientHeight } = map.getCanvas();
      if (fade && mix < 1) {
        ctx.globalAlpha = 1 - mix;
        drawWeather(ctx, clientWidth, clientHeight, timer.animationMs / 1000, fade.weather);
      }
      ctx.globalAlpha = mix;
      drawWeather(ctx, clientWidth, clientHeight, timer.animationMs / 1000, weather);
      ctx.globalAlpha = 1;
      const text = timeText(timer.seconds);
      if (clock.current && clock.current.textContent !== text) clock.current.textContent = text;
    }
    timer.render = render;
    render();
    map.on("move", render);
    map.on("resize", render);
    return () => {
      delete timer.render;
      map.off("move", render);
      map.off("resize", render);
    };
  }, [map, data, people, runs, hour, timer, date, weather, mode]);
  if (failed) return <p className="map-status" role="status">動きの表示を開始できません。静止地図を表示しています。</p>;
  if (!data) return null;
  return <div className="city-motion-panel">
    <div><button type="button" onClick={() => setMode(mode === "paused" ? "fixed" : "paused")}>
      {mode === "paused" ? "この時間で再生" : mode === "playing" ? "一時停止" : "動きを停止"}</button>
      <output aria-live="off" ref={clock} />
      <span>{mode === "playing" ? "連動中" : mode === "fixed" ? "固定 ×12" : "停止中"}</span>
      {!difference && <label><input type="checkbox" checked={walk} onChange={e => setWalk(e.target.checked)} />歩行者</label>}
    </div>
    <div><label><input type="checkbox" checked={weatherOn} onChange={e => setWeatherOn(e.target.checked)} />気象演出</label>
      {weatherOn && <span>{weather.source !== "なし" && weather.source + " · "}{weather.label}</span>}
    </div>
    {show && <div>{day ? runs.length ? "市電 · 予定ダイヤ" : "この時間帯の走行便なし" : "市電 · 対応ダイヤなし"}</div>}
    {walk && !difference && <div>歩行者は通過量のイメージ
      {crowd && <button type="button" onClick={zoomToCrowd}>地点 {crowd.locationId} の歩行者を拡大</button>}</div>}
  </div>;
}
