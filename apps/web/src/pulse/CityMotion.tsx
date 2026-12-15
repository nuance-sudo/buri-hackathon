import { drawWeather, type CityWeather } from "./weather.js";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Map as CityMap } from "maplibre-gl";
import type { TramFeed } from "../tram/analysis.js";
import { pedestrians, schedule, service } from "./motion.js";
import type { MotionData } from "./motion.js";
import { draw } from "./drawMotion.js";
import motionUrl from "../../../../data/map-lab/motion.json?url";

type Props = {
  weather: CityWeather; weatherOn: boolean; setWeatherOn: (value: boolean) => void;
  map: CityMap; reduced: boolean; date: string; hour: number; show: boolean;
  feed: TramFeed; difference: boolean;
  samples: readonly { site: { locationId: string }; value: number | null }[];
};

export function CityMotion({ weather, weatherOn, setWeatherOn, map, reduced, date, hour, samples, show, feed, difference }: Props) {
  const [data, setData] = useState<MotionData>();
  const [failed, setFailed] = useState(false);
  const [paused, setPaused] = useState(reduced);
  const [walk, setWalk] = useState(true);
  const elapsed = useRef(0);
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
  const people = useMemo(() => data && walk && !difference ? pedestrians(data, samples) : [], [data, walk, difference, samples]);
  useEffect(() => { elapsed.current = 0; }, [date, hour]);
  useEffect(() => {
    if (!data) return;
    const canvas = document.createElement("canvas");
    canvas.className = "city-motion-canvas";
    canvas.setAttribute("aria-hidden", "true");
    const ctx = canvas.getContext("2d");
    if (!ctx) { setFailed(true); return; }
    map.getCanvas().after(canvas);
    let frame = 0, last = performance.now();
    function render() {
      if (!ctx) return;
      draw(ctx, map, people, runs, hour, elapsed.current);
      drawWeather(ctx, map.getCanvas().clientWidth, map.getCanvas().clientHeight, elapsed.current / 1000, weather);
      const t = Math.floor(elapsed.current * 0.012);
      const text = [hour, Math.floor(t / 60), t % 60].map(n => String(n).padStart(2, "0")).join(":");
      if (clock.current && clock.current.textContent !== text) clock.current.textContent = text;
    }
    function tick(now: number) {
      if (now - last >= 40) {
        elapsed.current = (elapsed.current + Math.min(now - last, 200)) % 300000;
        last = now;
        render();
      }
      frame = requestAnimationFrame(tick);
    }
    render();
    if (!paused && (people.length || runs.length || weather.intensity)) frame = requestAnimationFrame(tick);
    map.on("move", render);
    map.on("resize", render);
    return () => {
      cancelAnimationFrame(frame);
      map.off("move", render);
      map.off("resize", render);
      canvas.remove();
    };
  }, [map, data, people, runs, hour, paused, date, weather]);
  if (failed) return <p className="map-status" role="status">動きの表示を開始できません。静止地図を表示しています。</p>;
  if (!data) return null;
  return <div className="city-motion-panel">
    <div><button type="button" onClick={() => setPaused(!paused)} disabled={!people.length && !runs.length && !weather.intensity}>
      {paused ? "動きを再生" : "動きを停止"}</button>
      <output aria-live="off" ref={clock} />
      {!difference && <label><input type="checkbox" checked={walk} onChange={e => setWalk(e.target.checked)} />歩行者</label>}
    </div>
    <div><label><input type="checkbox" checked={weatherOn} onChange={e => setWeatherOn(e.target.checked)} />気象演出</label>
      {weatherOn && <span>{weather.source !== "なし" && weather.source + " · "}{weather.label}</span>}
    </div>
    {show && <div>{day ? runs.length ? "市電 · 予定ダイヤ ×12" : "この時間帯の走行便なし" : "市電 · 対応ダイヤなし"}</div>}
    {walk && !difference && <div>歩行者は通過量のイメージ</div>}
  </div>;
}
