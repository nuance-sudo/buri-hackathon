import { PlaybackControls } from "../pulse/Playback.js";
import { useEffect, useRef, useState } from "react";
import type { Location, TramNetwork, WeatherHour } from "../../../../src/contracts/models.js";
import { areaColor, areaName, fmt, hourLabel, totalAt, waveform } from "./analysis.js";
import { Segment } from "./ui.js";
import { summarizeTramTimeline } from "../tram/analysis.js";
import type { TramFeed } from "../tram/analysis.js";

const CHART_H = 122;
const PAD_L = 48;
const PAD_R = 24;
const PLOT_TOP = 30;
const PLOT_BOT = 96;

export function Timeline({ ageLabel, sites, slots, weather, hour, first, setHour, setFirst, tram }: {
  ageLabel?: string; sites: readonly Location[]; slots: Parameters<typeof totalAt>[1]; weather?: readonly WeatherHour[];
  hour: number; first: 0 | 5; setHour: (hour: number) => void; setFirst?: (hour: 0 | 5) => void;
  tram: { feed: TramFeed; network?: TramNetwork; stops: readonly Location[]; reference?: string };
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const measure = () => {
      const next = Math.max(280, Math.round(el.clientWidth));
      setWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const hours = Array.from({ length: 24 - first }, (_, index) => index + first);
  const schedule = summarizeTramTimeline(tram.feed, tram.network, tram.stops, first, hour);
  const areas = [...new Set(sites.map((site) => site.areaId))].map((area) => {
    const members = sites.filter((site) => site.areaId === area);
    const totals = hours.map((h) => totalAt(members, slots, h));
    return { area, color: areaColor(area), values: totals.map(t => t.value),
      coverage: totals.map(t => (members.length - t.missing) + "/" + members.length + "地点") };
  });
  const rain = new Map(weather?.filter((reading) => reading.metricKey === "precipitation_mm")
    .map((reading) => [reading.hourJst, reading.value]));
  const maxRain = Math.max(1, ...hours.map((h) => rain.get(h) ?? 0));
  const rawMax = Math.max(1, ...areas.flatMap(({ values }) => values.map((value) => value ?? 0)));
  const unit = Math.pow(10, Math.floor(Math.log10(rawMax)));
  const ceiling = Math.ceil(rawMax / unit) * unit;

  const plotW = Math.max(160, width - PAD_L - PAD_R);
  const ticks = plotW >= 480 ? [0, 3, 5, 8, 12, 15, 18, 21, 23]
    : first === 0 ? [0, 6, 12, 18, 23] : [5, 10, 15, 19, 23];
  const x = (h: number) => PAD_L + ((h - first) / (23 - first)) * plotW;
  const y = (value: number) => PLOT_BOT - (value / ceiling) * (PLOT_BOT - PLOT_TOP);
  const currentX = x(hour);
  const pillW = 78;
  const pillX = Math.max(PAD_L, Math.min(width - PAD_R - pillW, currentX - pillW / 2));

  function handleChartClick(event: React.MouseEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const localX = event.clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, (localX - PAD_L) / plotW));
    const picked = Math.round(first + ratio * (23 - first));
    setHour(Math.max(first, Math.min(23, picked)));
  }

  return (
    <section className="timeline" aria-label="時間帯別の推移">
      <div className="timeline-main">
        <header>
          <h2>時間帯別の推移{ageLabel && " · " + ageLabel}</h2>
          <div className="timeline-legend">
            {areas.map(({ area, color }) => <span key={area}><i style={{ background: color }} />{areaName(area)}人流</span>)}
            <span><i className="rain-key" />降水量</span>
            <span><i className="tram-key" />電車予定</span>
          </div>
        </header>
        <div className="wave-host" ref={hostRef}>
          <svg
            width={width}
            height={CHART_H}
            viewBox={`0 0 ${width} ${CHART_H}`}
            className="wave"
            role="img"
            aria-label="エリア別の時間帯別人流、降水量、電車予定発車本数"
            onClick={handleChartClick}
          >
            {[0, ceiling / 2, ceiling].map((value) => (
              <g key={value}>
                <line x1={PAD_L} x2={width - PAD_R} y1={y(value)} y2={y(value)} className="wave-grid" />
                <text x={PAD_L - 8} y={y(value) + 4} textAnchor="end">{fmt(value)}</text>
              </g>
            ))}
            {ticks.filter((tick) => tick >= first).map((tick) => (
              <g key={tick}>
                <line x1={x(tick)} x2={x(tick)} y1={PLOT_TOP} y2={PLOT_BOT} className="wave-tick" />
                <text x={x(tick)} y={PLOT_BOT + 18} textAnchor="middle">{hourLabel(tick)}</text>
              </g>
            ))}
            <rect x={currentX - 4} y={PLOT_TOP} width={8} height={PLOT_BOT - PLOT_TOP} rx={2} className="wave-band" />
            {schedule.counts.map((count, index) => count !== null && (
              <line key={index} className="wave-tram" x1={x(first + index)} x2={x(first + index)} y1={PLOT_BOT}
                y2={PLOT_BOT - Math.max(1, 28 * count / Math.max(1, schedule.maxCount))}>
                <title>{hourLabel(first + index)} GTFS 予定発車 {count}本/時</title>
              </line>
            ))}
            {hours.map((h) => {
              const value = rain.get(h);
              if (value == null || value <= 0) return null;
              const barH = (value / maxRain) * (PLOT_BOT - PLOT_TOP - 6);
              return (
                <rect key={h} x={x(h) - 4} y={PLOT_BOT - barH} width={8} height={barH} rx={2} fill="#8199bd" opacity=".55">
                  <title>{hourLabel(h)} 降水 {fmt(value, " mm")}</title>
                </rect>
              );
            })}
            {areas.map(({ area, color, values, coverage }) => (
              <g key={area}>
                <path
                  d={waveform(values, (index) => x(first + index), y)}
                  fill="none"
                  stroke={color}
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {values.map((value, index) => value !== null && (ageLabel || index + first === hour ||
                  (values[index - 1] == null && values[index + 1] == null)) && (
                  <circle key={index} cx={x(first + index)} cy={y(value)} r={index + first === hour ? 4 : 2.5} fill={color} stroke="#0f1f26" strokeWidth={1.6}>
                    {ageLabel && <title>{areaName(area)} {first + index}時台 · {ageLabel} {fmt(value, "件")} · 有効 {coverage[index]}</title>}
                  </circle>
                ))}
              </g>
            ))}
            <line x1={currentX} x2={currentX} y1={22} y2={PLOT_BOT} className="wave-cursor" />
            <rect className="time-pill" x={pillX} y={2} width={pillW} height={20} rx={5} />
            <text className="time-text" x={pillX + pillW / 2} y={16} textAnchor="middle">{hour}時台 JST</text>
          </svg>
        </div>
        <div className="time-controls">
          <PlaybackControls />
          <input
            className="time-slider"
            type="range"
            min={first}
            max={23}
            step={1}
            value={hour}
            aria-label="時間帯"
            aria-valuetext={`${hour} 時台 JST`}
            onChange={(event) => setHour(Number(event.target.value))}
          />
          {setFirst ? <Segment<0 | 5> label="時間帯の範囲" options={[[5, "05–23時"], [0, "00–23時"]]} value={first} choose={setFirst} />
            : <small>5時〜24時</small>}
        </div>
      </div>
      <div className="gauges" aria-label="選択時刻の集計">
        {areas.map(({ area, color, values, coverage }) => (
          <div key={area}>
            <span>{areaName(area)}合計<small>{ageLabel ? "有効 " + coverage[hour - first] : "延べ通過"}</small></span>
            <strong style={{ color }}>{fmt(values[hour - first])}</strong>
          </div>
        ))}
        <div>
          <span>{ageLabel ? "集計対象外" : "欠測地点"}<small>選択時刻</small></span>
          <strong>{totalAt(sites, slots, hour).missing}<small> 地点</small></strong>
        </div>
        <div className="tram-gauge">
          <span>市内電車
            <small>{schedule.representativeName ? `${schedule.representativeName} · 予定` : "予定"}</small>
            {schedule.loopName && <small>{schedule.loopName} {schedule.loopCount ?? "—"}本/時</small>}
            {tram.reference && <small>参照 {tram.reference}</small>}
          </span>
          <strong>{schedule.count ?? "—"}<small>{schedule.count !== null ? " 本/時" :
            tram.feed.validityStatus === "outside_feed_validity" ? " 有効版なし" : " データなし"}</small></strong>
        </div>
      </div>
    </section>
  );
}
