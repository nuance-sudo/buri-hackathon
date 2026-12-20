import { useEffect, useRef, useState } from "react";
import { PulseMap, type MapControls } from "../pulse/PulseMap.js";
import { initialBasemap } from "../pulse/basemaps.js";
import { Playback, PlaybackControls, usePlayback } from "../pulse/Playback.js";
import { cityWeather } from "../pulse/weather.js";
import { difference } from "../pulse/analysis.js";
import type { LocationContextResult } from "../../../../src/contracts/models.js";
import { Profile } from "../pulse/Drawer.js";
import { Icon, Segment } from "../pulse/ui.js";
import { useApi, usePreviewLogout } from "../api/client.js";
import { ConversationPanel, type PanelActions } from "./ConversationPanel.js";
import { labels, reading, useDemoData, type Aggregate, type DemoData, type Selection } from "./snapshot.js";
import styles from "./conversation.css?inline";

export function ConversationMap() {
  const logout = usePreviewLogout();
  const { data, error } = useDemoData();
  const controls = logout && <button type="button" className="preview-logout" onClick={logout}>ログアウト</button>;
  return <>
    <style>{styles}</style>
    {data ? <Demo data={data} actions={controls} /> :
      <main role="status">{error ?? "実測と予測のデータを読み込んでいます…"}{controls}</main>}
  </>;
}

function Demo({ data, actions }: { data: DemoData; actions?: React.ReactNode }) {
  const [panel, setPanel] = useState<"chat" | "profile" | null>(null);
  const profile = panel === "profile";
  const [radius, setRadius] = useState<250 | 500>(250);
  const context = useApi<LocationContextResult>("location-context", { radiusM: radius }, profile, data);
  const controls = useRef<MapControls>(undefined);
  const bridge = useRef<PanelActions>(null);
  const [basemap, setBasemap] = useState(() =>
    initialBasemap(new URLSearchParams(location.search).get("basemap"), undefined, false),
  );
  const playback = usePlayback(11, 0, true);
  const { hour, seek, mode, setMode } = playback;
  const [plan, setPlan] = useState<Selection>(() => ({
    date: data.calendar.latest,
    forecast: false,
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
      setPanel(null);
      setAggregate(null);
    }
  }, [mode]);
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      if (panel === "profile" || (panel === "chat" && !bridge.current?.escape())) setPanel(null);
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [panel]);
  function showPanel(next: "chat" | "profile") {
    setMode("paused");
    setPanel(next);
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
          <div className="conversation-date">
            <input type="date" aria-label="表示日" value={date} min={data.available[0]}
              max={[data.calendar.latest, ...data.calendar.predicted].sort().at(-1)}
              onChange={e => e.target.value && bridge.current?.day(e.target.value)} />
            <select aria-label="データの種類" value={plan.forecast ? "forecast" : "observed"}
              onChange={e => bridge.current?.day(date, e.target.value === "forecast")}>
              <option value="observed" disabled={!data.calendar.observed.has(date)}>実測</option>
              <option value="forecast" disabled={!data.calendar.predicted.has(date)}>予測</option>
            </select>
          </div>
          <span className="simple-kind">
            {ageLabel ? "推定" + ageLabel : "全体"} · {aggregate ? aggregate.label + " (" + aggregate.unit + ")" : "件/時"}
          </span>
          <div className="conversation-actions">
            <button type="button" className="layout-toggle profile-toggle" aria-expanded={profile}
              aria-label="都市プロファイル" onClick={() => profile ? setPanel(null) : showPanel("profile")}>
              <Icon name="layers" /><span>都市プロファイル</span><span>詳細</span>
            </button>
            {actions}
          </div>
        </div>
      </header>
      <main className="workspace simple-map conversation" data-asking={panel !== null}>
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
            radius={profile ? radius : undefined}
            comparisonId={places[1]?.locationId}
            activeEvents={
              data.festival && date === data.festival.session.dateJst ? [data.festival] : []
            }
            selectSite={(id) => {
              if (!profile) showPanel("chat");
              bridge.current?.pick(id);
            }}
            readingKind={plan.forecast && !aggregate ? "予測" : undefined}
            synthetic={data.synthetic}
            tram={{ stops: data.stops, network: data.network, feed: day.feed, date, hour }}
          />
          {!panel && (
            <button type="button" className="launch-copilot" onClick={() => showPanel("chat")}>
              まちの動き
            </button>
          )}
        </div>
        <div className="assistant-slot" hidden={panel !== "chat"}>
          <ConversationPanel
            data={data}
            open={panel === "chat"}
            pair={places}
            date={date}
            forecast={plan.forecast}
            hour={hour}
            age={age}
            bridge={bridge}
            camera={() => controls.current?.capture()}
            onOpen={() => showPanel("chat")}
            onClose={() => setPanel(null)}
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
        {profile && <aside className="assistant-slot" aria-label="都市プロファイル">
          <div className="live-panel city-profile">
            <header>
              <h2>都市プロファイル</h2>
              <button type="button" className="lp-close" aria-label="詳細を閉じる" onClick={() => setPanel(null)}>×</button>
            </header>
            <div className="profile-controls">
              <select aria-label="観測地点" value={places[0].locationId} onChange={e => bridge.current?.pick(e.target.value)}>
                {data.sites.map(site => <option key={site.locationId} value={site.locationId}>{site.displayName}</option>)}
              </select>
              <Segment<250 | 500> label="集計半径" options={[[250, "250m"], [500, "500m"]]} value={radius} choose={setRadius} />
            </div>
            <div className="drawer-body">
              {context?.error ? <p role="alert">{context.error}</p> : !context?.result ?
                <p role="status">都市プロファイルを読み込んでいます…</p> :
                <Profile site={places[0]} contexts={context.result.items} available={context.result.items.length > 0}
                  radius={radius} hour={hour} samples={samples} flow={{
                    label: `${plan.forecast ? "予測" : "通行量"}（${ageLabel ? ageLabel + " · " : ""}${aggregate?.label ?? hour + "時台"}）`,
                    unit: " " + (aggregate?.unit ?? "件"),
                  }} />}
            </div>
          </div>
        </aside>}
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
