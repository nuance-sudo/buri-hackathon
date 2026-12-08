import { useEffect, useRef, useState } from "react";
import type { Location, TramNetwork, WeatherHour } from "../../../../src/contracts/models.js";
import { areaColor, areaName, fmt, hourLabel, totalAt, waveform } from "./analysis.js";
import { Icon, Segment } from "./ui.js";
import { feedLabel, summarizeTramTimeline, TRAM_AVERAGE_NOTE, TRAM_SCHEDULE_NOTE } from "../tram/analysis.js";
import type { TramFeed } from "../tram/analysis.js";

const ticks = [0, 3, 5, 8, 12, 15, 18, 21, 23];
const CHART_H = 122;
const PAD_L = 48;
const PAD_R = 24;
const PLOT_TOP = 30;
const PLOT_BOT = 96;

export function Timeline({ sites, slots, weather, hour, first, setHour, setFirst, playing, setPlaying, tram }: {
  sites: readonly Location[]; slots: Parameters<typeof totalAt>[1]; weather?: readonly WeatherHour[];
  hour: number; first: 0 | 5; setHour: (hour: number) => void; setFirst: (hour: 0 | 5) => void;
  playing: boolean; setPlaying: (playing: boolean) => void;
  tram: { feed: TramFeed; network?: TramNetwork; stops: readonly Location[]; reference?: string; show: boolean };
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
    return { area, color: areaColor(area), values: hours.map((h) => totalAt(members, slots, h).value) };
  });
  const rain = new Map(weather?.filter((reading) => reading.metricKey === "precipitation_mm")
    .map((reading) => [reading.hourJst, reading.value]));
  const maxRain = Math.max(1, ...hours.map((h) => rain.get(h) ?? 0));
  const rawMax = Math.max(1, ...areas.flatMap(({ values }) => values.map((value) => value ?? 0)));
  const unit = Math.pow(10, Math.floor(Math.log10(rawMax)));
  const ceiling = Math.ceil(rawMax / unit) * unit;

  const plotW = Math.max(160, width - PAD_L - PAD_R);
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
          <h2>時間帯別の推移</h2>
          <div className="timeline-legend">
            {areas.map(({ area, color }) => <span key={area}><i style={{ background: color }} />{areaName(area)}人流</span>)}
            <span><i className="rain-key" />降水量（別尺度）</span>
            {tram.show && <span><i className="tram-key" />電車予定（別尺度・GTFS）</span>}
          </div>
        </header>
        <div className="wave-host" ref={hostRef}>
          <svg
            width={width}
            height={CHART_H}
            viewBox={`0 0 ${width} ${CHART_H}`}
            className="wave"
            role="img"
            aria-label={tram.show ? "エリア別の時間帯別人流、降水量、電車予定発車本数" : "エリア別の時間帯別人流と降水量"}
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
            {tram.show && schedule.counts.map((count, index) => count !== null && (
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
            {areas.map(({ area, color, values }) => (
              <g key={area}>
                <path
                  d={waveform(values, (index) => x(first + index), y)}
                  fill="none"
                  stroke={color}
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {values.map((value, index) => value !== null && (index + first === hour ||
                  (values[index - 1] == null && values[index + 1] == null)) && (
                  <circle key={index} cx={x(first + index)} cy={y(value)} r={4} fill={color} stroke="#0f1f26" strokeWidth={1.6} />
                ))}
              </g>
            ))}
            <line x1={currentX} x2={currentX} y1={22} y2={PLOT_BOT} className="wave-cursor" />
            <rect className="time-pill" x={pillX} y={2} width={pillW} height={20} rx={5} />
            <text className="time-text" x={pillX + pillW / 2} y={16} textAnchor="middle">{hourLabel(hour)} JST</text>
          </svg>
        </div>
        <div className="time-controls">
          <button type="button" className="icon-button" aria-label={playing ? "停止" : "再生"} onClick={() => setPlaying(!playing)}>
            <Icon name={playing ? "pause" : "play"} />
          </button>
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
          <Segment<0 | 5> label="時間帯の範囲" options={[[5, "05–23時"], [0, "00–23時"]]} value={first} choose={setFirst} />
        </div>
      </div>
      <div className="gauges" aria-label="選択時刻の集計">
        {areas.map(({ area, color, values }) => (
          <div key={area}>
            <span>{areaName(area)}合計<small>延べ通過</small></span>
            <strong style={{ color }}>{fmt(values[hour - first])}</strong>
          </div>
        ))}
        <div>
          <span>欠測地点<small>選択時刻</small></span>
          <strong>{totalAt(sites, slots, hour).missing}<small> 地点</small></strong>
        </div>
        {tram.show && <div className="tram-gauge">
          <span>市内電車（予定）
            <small>{schedule.representativeName}</small>
            {schedule.loopName && <small>{schedule.loopName} {schedule.loopCount ?? "—"}{schedule.loopCount != null && "本/時"}</small>}
            <small title={TRAM_SCHEDULE_NOTE}>GTFS予定 · 非乗客数</small>
          </span>
          <strong>{schedule.count ?? "—"}<small>{schedule.count !== null ? " 本/時" :
            tram.feed.validityStatus === "outside_feed_validity" ? " 有効版なし" : " データなし"}</small></strong>
          <small className="tram-gauge-note">{feedLabel(tram.feed)}
            {tram.reference && <><br />参照 {tram.reference} · {TRAM_AVERAGE_NOTE}</>}
            <br />実運行実績とは区別します。
          </small>
        </div>}
      </div>
    </section>
  );
}
