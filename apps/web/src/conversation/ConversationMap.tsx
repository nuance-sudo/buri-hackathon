import { useEffect, useRef, useState } from "react";
import { PulseMap, type MapControls } from "../pulse/PulseMap.js";
import { initialBasemap } from "../pulse/basemaps.js";
import { Playback, PlaybackControls, usePlayback } from "../pulse/Playback.js";
import { cityWeather } from "../pulse/weather.js";
import { difference } from "../pulse/analysis.js";
import { usePreviewLogout } from "../api/client.js";
import { ConversationPanel, type PanelActions } from "./ConversationPanel.js";
import { dates, labels, reading, useDemoData, type Aggregate, type DemoData, type Selection } from "./snapshot.js";
import styles from "./conversation.css?inline";

export function ConversationMap({ onShowMap }: { onShowMap?: () => void } = {}) {
  const logout = usePreviewLogout();
  const { data, error } = useDemoData();
  const controls = onShowMap && <div className="preview-actions">
    <button type="button" className="layout-toggle preview-switch" onClick={onShowMap}>通常地図</button>
    <button type="button" className="preview-logout" onClick={logout}>ログアウト</button>
  </div>;
  return <>
    <style>{styles}</style>
    {data ? <Demo data={data} actions={controls} onShowMap={onShowMap} /> :
      <main role="status">{error ?? "6月6日と13日のデータを読み込んでいます…"}{controls}</main>}
  </>;
}

function Demo({ data, actions, onShowMap }: { data: DemoData; actions?: React.ReactNode; onShowMap?: () => void }) {
  const [open, setOpen] = useState(true);
  const controls = useRef<MapControls>(undefined);
  const bridge = useRef<PanelActions>(null);
  const started = useRef(false);
  const [basemap, setBasemap] = useState(() =>
    initialBasemap(new URLSearchParams(location.search).get("basemap"), undefined, false),
  );
  const playback = usePlayback(11, 0, true);
  const { hour, seek, mode, setMode } = playback;
  const [plan, setPlan] = useState<Selection>(() => ({
    date: dates[1],
    age: null,
    hour,
    places: ["17", "20"].map((id) => data.sites.find((site) => site.locationId === id)!),
  }));
  const [aggregate, setAggregate] = useState<Aggregate | null>(null);
  const { date, places, age } = plan;
  const day = data.days.get(date)!;
  const ageLabel = age === null ? undefined : labels[age];
  const samples = data.sites.map((site) => ({
    site,
    ageLabel,
    quality: "データなし",
    change: difference(null, null),
    value: aggregate ? (aggregate.values.get(site.locationId) ?? null) : reading(data, plan, site, hour),
  }));

  useEffect(() => {
    if (mode === "playing") {
      setOpen(false);
      setAggregate(null);
    }
  }, [mode]);
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (open && event.key === "Escape" && !event.isComposing && !bridge.current?.escape()) setOpen(false);
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [open]);
  function showPanel() {
    setMode("paused");
    setOpen(true);
  }

  return (
    <Playback.Provider value={playback}>
      <header className="topbar simple-top">
        <div className="brand-mark" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <div className="brand">
          <strong>TOYAMA PULSE</strong>
          <span>富山駅 – 総曲輪・西町</span>
        </div>
        <div className="header-actions">
          <select aria-label="表示日" value={date} onChange={(e) => bridge.current?.day(e.target.value)}>
            {dates.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
          <span className="simple-kind">
            {ageLabel ? "推定" + ageLabel : "全体"} ·{" "}
            {aggregate ? aggregate.label + " (" + aggregate.unit + ")" : "件/時"}
          </span>
          {actions ?? <a className="layout-toggle" href="?copilot=1">定型質問版</a>}
        </div>
      </header>
      <main className="workspace simple-map conversation" data-asking={open}>
        <div className="observation-map">
          <PulseMap
            lightTheme
            controls={controls}
            sites={data.sites}
            samples={samples}
            mode="pulse"
            reduced={
              new URLSearchParams(location.search).get("motion") === "reduce" ||
              matchMedia("(prefers-reduced-motion: reduce)").matches
            }
            weather={cityWeather(
              day.weather.filter((row) => row.hourJst === hour),
              "observed",
            )}
            maxValue={Math.max(1, ...samples.map((row) => row.value ?? 0))}
            basemap={basemap}
            setBasemap={setBasemap}
            primary={places[0]}
            comparisonId={places[1]?.locationId}
            activeEvents={
              date === data.session.dateJst ? [{ event: data.event, session: data.session, venue: data.venue }] : []
            }
            selectSite={(id) => {
              showPanel();
              bridge.current?.pick(id);
            }}
            synthetic={data.synthetic}
            tram={{ stops: data.stops, network: data.network, feed: day.feed, date, hour }}
          />
          {!open && (
            <button type="button" className="launch-copilot" onClick={showPanel}>
              まちの動き
            </button>
          )}
        </div>
        <div className="assistant-slot" hidden={!open}>
          <ConversationPanel
            onShowMap={onShowMap}
            data={data}
            open={open}
            started={started}
            pair={places}
            date={date}
            hour={hour}
            age={age}
            bridge={bridge}
            camera={() => controls.current?.capture()}
            onClose={() => setOpen(false)}
            move={(next, frame, view, totals) => {
              setMode("paused");
              setPlan(next);
              setAggregate(totals ?? null);
              seek(next.hour);
              if (view) controls.current?.jump(view);
              else if (frame?.length) controls.current?.showPair(frame);
            }}
          />
        </div>
        <section className="simple-time" aria-label="地図の時間操作">
          <PlaybackControls />
          <input
            type="range"
            min={0}
            max={23}
            value={hour}
            aria-label="地図の時刻"
            onChange={(e) => bridge.current?.seek(Number(e.target.value))}
          />
        </section>
      </main>
    </Playback.Provider>
  );
}
