import { useEffect, useRef } from "react";
import { fishingScene } from "./fishing-scene.js";

// Keep the measurement on the local message, separate from the analysis and its evidence.
export function landFish(startedAt: number, landedAt: number) {
  const seconds = Math.max(0, landedAt - startedAt) / 1000;
  const length = Math.round(18 + 76 * (1 - Math.exp(-seconds / 21)));
  const name = length < 35 ? "コズクラ" : length < 60 ? "フクラギ" : length < 80 ? "ガンド" : "ブリ";
  return { startedAt, landedAt, name, length };
}

type Catch = ReturnType<typeof landFish>;

function FishingBoat({ startedAt, result }: { startedAt: number; result?: Catch }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const draw = fishingScene(context);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const staticMap = new URLSearchParams(location.search).get("motion") === "reduce";
    let frame = 0;
    let last = -Infinity;
    function paint(now: number) {
      const still = staticMap || reduced.matches;
      const age = result ? Math.max(0, (now - result.landedAt) / 1000) : 0;
      const finished = still || age >= 1.5;
      if (finished || now - last >= 32) {
        last = now;
        draw((now - startedAt) / 1000, still, result && { length: result.length, age });
      }
      if (!finished) frame = requestAnimationFrame(paint);
    }
    function refresh() {
      cancelAnimationFrame(frame);
      last = -Infinity;
      paint(performance.now());
    }
    refresh();
    reduced.addEventListener("change", refresh);
    return () => {
      cancelAnimationFrame(frame);
      reduced.removeEventListener("change", refresh);
    };
  }, [startedAt, result]);
  return <canvas ref={canvas} aria-hidden="true" width={384} height={192} />;
}

export function FishingWait({ startedAt }: { startedAt: number }) {
  return <span className="msg-fishing" role="status">
    <FishingBoat startedAt={startedAt} />
    人通りを分析中…
  </span>;
}

export function FishingResult({ result }: { result: Catch }) {
  return <div className="msg-catch">
    <FishingBoat startedAt={result.startedAt} result={result} />
    <span>釣果　{result.name}　{result.length} cm</span>
  </div>;
}
