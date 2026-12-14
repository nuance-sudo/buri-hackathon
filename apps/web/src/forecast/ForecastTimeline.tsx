import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { areaColor, areaName, signed, waveform } from "../pulse/analysis.js";
import { forecastAreas } from "./areas.js";
import type { ForecastLayer } from "./ForecastView.js";
import type { ForecastSite } from "../../../../src/contracts/forecast.js";
import type { Location } from "../../../../src/contracts/models.js";
import { Icon, Segment } from "../pulse/ui.js";
import "./timeline.css";

type Series = readonly (number | null)[];

interface Props {
  sites: readonly Location[];
  rows: readonly ForecastSite[];
  layer: ForecastLayer;
  name: string;
  predictions: Series;
  observations: Series | null;
  hour: number;
  playing: boolean;
  setPlaying: (value: boolean) => void;
  onHour: (value: number) => void;
}

const ticks = [0, 6, 12, 18, 23] as const;
const lastHour = 23;
const chartHeight = 100;
const plotTop = 10;
const plotBottom = 77;
const sidePadding = 41;
const counts = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 0 });
const axisCounts = new Intl.NumberFormat("ja-JP", { notation: "compact", maximumFractionDigits: 1 });
const formatTime = (hour: number) => String(hour).padStart(2, "0") + ":00";
const formatCount = (count: number | null | undefined) => count == null ? "欠測" : counts.format(count) + " 人";

function plotLimit(lines: readonly Series[]) {
  const maximum = Math.max(1, ...lines.flatMap(line => line.map(value => Math.abs(value ?? 0))));
  const step = 10 ** Math.floor(Math.log10(maximum));
  return Math.ceil(maximum / step / 2) * 2 * step;
}

function areaPath(values: Series, x: (index: number) => number, y: (value: number) => number) {
  const paths: string[] = [];
  let start = 0;
  for (let index = 0; index < values.length; index++) {
    const value = values[index];
    if (value === null) continue;
    if (values[index - 1] == null) {
      start = index;
      paths.push(`M${x(index)},${plotBottom} L${x(index)},${y(value)}`);
    } else {
      paths.push(`L${x(index)},${y(value)}`);
    }
    if (values[index + 1] == null) paths.push(`L${x(index)},${plotBottom} L${x(start)},${plotBottom} Z`);
  }
  return paths.join(" ");
}

const areaLabels = { predicted: "予測", observed: "実測", error: "予測 − 実測" };

export function ForecastTimeline({ sites, rows, layer, name, predictions, observations, hour, onHour, playing, setPlaying }: Props) {
  const gradientId = useId();
  const hostRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const measure = () => setWidth(Math.max(sidePadding * 2 + 1, host.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const [scope, setScope] = useState<"area" | "site">("area");
  const areas = useMemo(() => forecastAreas(sites, rows, layer), [sites, rows, layer]);
  const byArea = scope === "area";
  const isDelta = byArea && layer === "error";
  const ceiling = plotLimit(byArea ? areas.map(a => a.values) : [predictions, observations ?? []]);
  const floor = isDelta ? -ceiling : 0;
  const levels = isDelta ? [floor, 0, ceiling] : [0, ceiling / 2, ceiling];
  const readings = areas.map(({ area, values, valid, total, pending }) => {
    const value = values[hour];
    const text = value === null ? (pending ? "未到着" : "欠測")
      : isDelta ? signed(value, " 人") : formatCount(value);
    return { area, text, coverage: `${valid[hour]}/${total}地点` };
  });
  const readout = byArea
    ? [areaLabels[layer], ...readings.map(r => `${areaName(r.area)} ${r.text} ${r.coverage}`)].join("、")
    : `予測 ${formatCount(predictions[hour])}、実測 ${observations ? formatCount(observations[hour]) : "未到着"}`;
  const plotWidth = width - 2 * sidePadding;
  const x = (index: number) => sidePadding + index / lastHour * plotWidth;
  const y = (value: number) => plotBottom - (value - floor) / (ceiling - floor) * (plotBottom - plotTop);
  const currentX = x(hour);

  const pickHour = (event: MouseEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const coordinate = (event.clientX - box.left) * width / box.width;
    const picked = Math.round((coordinate - sidePadding) / plotWidth * lastHour);
    onHour(Math.min(lastHour, Math.max(0, picked)));
  };

  function markers(values: Series, className: string, selectedRadius: number) {
    return values.map((value, index) => value !== null && (
      index === hour || (values[index - 1] == null && values[index + 1] == null)
    ) && (
      <circle key={index} className={className} cx={x(index)} cy={y(value)} r={index === hour ? selectedRadius : 2.5} />
    ));
  }

  return (
    <section className="forecast-timeline" data-scope={scope} aria-label="時間帯別の予測と実測">
      <header className="forecast-timeline-header">
        <Segment<"area" | "site"> label="人流の集計単位" value={scope} choose={setScope}
          options={[["area", "エリア別"], ["site", "地点別"]]} />
        <h2>{byArea ? areaLabels[layer] + " · 延べ通過" : name}</h2>
        <span className="forecast-timeline-time">{formatTime(hour)} JST</span>
        <div className="forecast-timeline-readings">
          {byArea ? readings.map(({ area, text, coverage }) => (
            <span key={area} className="area-reading" data-area={area}>
              <i aria-hidden="true" style={{ borderColor: areaColor(area) }} />
              {areaName(area)} <strong style={{ color: areaColor(area) }}>{text}</strong> <small>{coverage}</small>
            </span>
          )) : <>
            <span><i className="forecast-key" aria-hidden="true" />予測 <strong>{formatCount(predictions[hour])}</strong></span>
            <span><i className="observed-key" aria-hidden="true" />実測 <strong>{observations ? formatCount(observations[hour]) : "未到着"}</strong></span>
          </>}
        </div>
      </header>
      <div className="forecast-timeline-plot" ref={hostRef}>
        <svg
          viewBox={`0 0 ${width} ${chartHeight}`}
          height={chartHeight}
          className="forecast-timeline-chart"
          aria-hidden="true"
          onClick={pickHour}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" x2="0" y1={plotTop} y2={plotBottom} gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="var(--mint)" stopOpacity=".24" />
              <stop offset="100%" stopColor="var(--mint)" stopOpacity=".025" />
            </linearGradient>
          </defs>
          {levels.map((value) => (
            <g key={value}>
              <line className={isDelta && value === 0 ? "forecast-zero" : "forecast-grid"} x1={sidePadding} x2={x(lastHour)} y1={y(value)} y2={y(value)} />
              <text x={sidePadding - 7} y={y(value) + 3} textAnchor="end">{axisCounts.format(value)}</text>
            </g>
          ))}
          {ticks.map((tick) => (
            <g key={tick}>
              <line className="forecast-grid" x1={x(tick)} x2={x(tick)} y1={plotTop} y2={plotBottom} />
              <text x={x(tick)} y={plotBottom + 16} textAnchor="middle">{formatTime(tick)}</text>
            </g>
          ))}
          {byArea ? areas.map(({ area, values }) => (
            <g key={area} data-series={area} color={areaColor(area)}>
              <path className="area-line" d={waveform(values, x, y)} />
              {markers(values, "area-point", 3.8)}
            </g>
          )) : <>
            <path d={areaPath(predictions, x, y)} fill={`url(#${gradientId})`} />
            {observations && <path className="observed-line" d={waveform(observations, x, y)} />}
            {/* Keep both lines legible when they overlap. */}
            <path className="forecast-line" d={waveform(predictions, x, y)} />
            {markers(predictions, "forecast-point", 3.8)}
            {observations && markers(observations, "observed-point", 5.5)}
          </>}
          <line className="forecast-cursor" x1={currentX} x2={currentX} y1={plotTop} y2={plotBottom} />
        </svg>
      </div>
      <div className="forecast-timeline-controls">
        <button type="button" className="icon-button" aria-label={playing ? "停止" : "再生"} onClick={() => setPlaying(!playing)}>
          <Icon name={playing ? "pause" : "play"} />
        </button>
        <button type="button" aria-label="前の時刻" disabled={hour <= 0} onClick={() => onHour(hour - 1)}>
          <span aria-hidden="true">‹</span>
        </button>
        <input
          type="range"
          min={0}
          max={lastHour}
          step={1}
          value={hour}
          aria-label="予測時刻"
          aria-valuetext={`${hour}時台 JST、${readout}`}
          onChange={(event) => onHour(Number(event.currentTarget.value))}
        />
        <button type="button" aria-label="次の時刻" disabled={hour >= lastHour} onClick={() => onHour(hour + 1)}>
          <span aria-hidden="true">›</span>
        </button>
      </div>
    </section>
  );
}
