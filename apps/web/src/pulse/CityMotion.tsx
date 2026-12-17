import { Playback } from "./Playback.js";
import { drawWeather, type CityWeather } from "./weather.js";
import { useContext, useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import type { Map as CityMap } from "maplibre-gl";
import type { TramFeed } from "../tram/analysis.js";
import { pedestrians, schedule, service } from "./motion.js";
import type { Crowd, MotionData } from "./motion.js";
import { draw } from "./drawMotion.js";
import motionUrl from "../../../../data/map-lab/motion.json?url";

type Props = {
  crowd?: Crowd;
  weather: CityWeather;
  map: CityMap; date: string; hour: number;
  feed: TramFeed; difference: boolean;
  samples: readonly { site: { locationId: string }; value: number | null }[];
};

export function CityMotion({ crowd, weather, map, date, hour, samples, feed, difference }: Props) {
  const [data, setData] = useState<MotionData>();
  const [failed, setFailed] = useState(false);
  const { mode, clock: timer } = useContext(Playback)!;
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
  const day = data && feed.validityStatus === "valid" && feed.date === date
    ? service(data, date, feed.uid) : null;
  const runs = useMemo(() => data ? schedule(data, day, hour) : [], [data, day, hour]);
  const people = useMemo(() => data && !difference ? pedestrians(data, samples, crowd) : [], [data, difference, samples, crowd]);
  const surface = useRef<CanvasRenderingContext2D | null>(null);
  const prior = useRef<{ hour: number; people: typeof people; weather: CityWeather } | null>(null);
  useLayoutEffect(() => {
    const canvas = document.createElement("canvas");
    canvas.className = "city-motion-canvas";
    canvas.setAttribute("aria-hidden", "true");
    const ctx = canvas.getContext("2d");
    if (!ctx) { setFailed(true); return; }
    map.getCanvas().after(canvas);
    surface.current = ctx;
    return () => {
      surface.current = null;
      canvas.remove();
    };
  }, [map]);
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
  if (failed) return <p className="map-status" role="status">一部の演出を読み込めませんでした。</p>;
  return null;
}
