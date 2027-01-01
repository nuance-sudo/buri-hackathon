import { dayAreas, useEventSchedule, MapDates } from "./map-events.js";
import type { AreaFocus } from "../pulse/event-areas.js";
import { summarizeTramFeed } from "../tram/analysis.js";
import { DateHost } from "./HeaderDate.js";
import { firstObservationHour } from "../../../../src/conversation/time.js";
import { useMemo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { PulseMap, useCityPreload, type MapControls } from "../pulse/PulseMap.js";
import { initialBasemap, type Basemap } from "../pulse/basemaps.js";
import { Playback, PlaybackControls, usePlayback } from "../pulse/Playback.js";
import { cityWeather } from "../pulse/weather.js";
import { difference } from "../pulse/analysis.js";
import { Icon } from "../pulse/ui.js";
import { usePreviewLogout } from "../api/client.js";
import { CityProfile, type ProfileTab } from "./CityProfile.js";
import { ConversationPanel, type PanelActions } from "./ConversationPanel.js";
import { initialSelection, selectHour } from "./selection-state.js";
import { readTools } from "./read-tools.js";
import { labels, reading, useDemoData, type Aggregate, type DemoData } from "./snapshot.js";
import styles from "./conversation.css?inline";

export function ConversationMap() {
  const logout = usePreviewLogout();
  const { data, error } = useDemoData();
  const [initial] = useState(() => initialBasemap(new URLSearchParams(location.search).get("basemap"), undefined, false));
  const cityPreload = useCityPreload(initial === "city-3d" && !error);
  const controls = logout && <button type="button" className="preview-logout" onClick={logout}>ログアウト</button>;
  return <>
    <style>{styles}</style>
    {data ? <Demo data={data} actions={controls} initial={initial} cityPreload={cityPreload} /> :
      <main role="status">{error ?? "実測と予測のデータを読み込んでいます…"}{error && <button onClick={() => location.reload()}>再読み込み</button>}{controls}</main>}
  </>;
}

function Demo({ data, actions, initial, cityPreload }: {
  data: DemoData; actions?: React.ReactNode; initial: Basemap; cityPreload: ReturnType<typeof useCityPreload>;
}) {
  const [showWarning, setShowWarning] = useState(data.forecastFailed);
  const [dateHost,setDateHost] = useState<HTMLDivElement | null>(null);
  const focusSearch = useRef(false);
  const slot = useRef<HTMLDivElement>(null);
  const pendingFrame = useRef<Readonly<DemoData["sites"]> | undefined>(undefined);
  const [panel, setPanel] = useState<"chat" | ProfileTab | null>(() =>
    new URLSearchParams(location.search).get("assist") === "1" ? "chat" : null);
  const profile = panel === "attributes" || panel === "context";
  const [radius, setRadius] = useState<250 | 500>(250);
  const controls = useRef<MapControls>(undefined);
  const bridge = useRef<PanelActions>(null);
  const [basemap, setBasemap] = useState(initial);
  const [plan, setPlan] = useState(() => initialSelection(data.sites, data.initialPeriod, data.version));
  const [aggregate, setAggregate] = useState<Aggregate | null>(null);
  const { date, places, age } = plan;
  const [schedule, setSchedule] = useEventSchedule();
  const [eventView, setEventView] = useState<{day:string; focus?:AreaFocus}>();
  // ConversationPanel remounts AssistPanel on open/close. Keep references
  // here, independently of transient input and the map's previous selection.
  const dialogue=useRef<{revision:number;topic:import("./event-dialogue.js").Topic}|undefined>(undefined);
  const nearbyRequest=useRef(false);
  const eventDay = eventView?.day;
  const displayDate = eventDay ?? date;
  const areas = useMemo(()=>{
    const focus=eventView?.focus;
    if (!focus?.occurrenceId) return dayAreas(schedule,displayDate);
    const ids=new Set([focus,...focus.additional ?? []].map(f=>f.occurrenceId));
    return dayAreas(schedule.filter(row=>ids.has(row.occurrenceId)),displayDate,false);
  },[schedule,displayDate,eventView]);
  const emptyFeed = useMemo(()=>summarizeTramFeed([]),[]);
  const first = firstObservationHour(date);
  const reducedMotion = new URLSearchParams(location.search).get("motion") === "reduce" ||
    matchMedia("(prefers-reduced-motion: reduce)").matches;
  const playback = usePlayback(plan.hour, first, reducedMotion || panel !== null);
  const { hour, seek, mode, setMode } = playback;
  const day = data.days.get(date)!;
  // Measure the result, not the (often much shorter) draft that preceded it.
  useLayoutEffect(() => {
    if (focusSearch.current && panel === "chat") {
      slot.current?.querySelector<HTMLInputElement>(".as-input input")?.focus({ preventScroll: true });
      focusSearch.current = false;
    }
    if (pendingFrame.current) {
      controls.current?.showPair(pendingFrame.current);
      pendingFrame.current = undefined;
    }
  }, [panel, plan]);
  // Mobile keyboards may shrink only the visual viewport, leaving 100dvh unchanged.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const dock = slot.current;
    if (!viewport || !dock || panel !== "chat") return;
    const update = () => {
      const covered = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      dock.style.setProperty("--keyboard", (viewport.scale === 1 ? covered : 0) + "px");
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      dock.style.removeProperty("--keyboard");
    };
  }, [panel]);
  const ageLabel = age === null ? undefined : labels[age];
  const activeEvents = !eventDay && data.festival && date === data.festival.session.dateJst ? [data.festival] : [];
  const samples = data.sites.map((site) => ({
    site,
    ageLabel,
    quality: "データなし",
    change: difference(null, null),
    value: eventDay ? null : aggregate ? (aggregate.values.get(site.locationId) ?? null) : reading(data, plan, site, hour),
  }));

  // Playback is another time selection. Synchronize at slot boundaries only,
  // without seeking the clock again, requesting a model or writing chat history.
  useLayoutEffect(() => {
    if (mode !== "playing") return;
    setPanel(null);
    setAggregate(null);
    setPlan(current => {
      const next = selectHour(current, hour);
      if (next === current) return current;
      if (next.view === "rank") {
        const ranked = readTools(data).comparePlaces(next).slice(0, 2);
        if (ranked.length) next.places = ranked;
      }
      return { ...next, revision: current.revision + 1 };
    });
  }, [mode, hour, data]);
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      if (profile || (panel === "chat" && !bridge.current?.escape())) setPanel(null);
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [panel, profile]);
  function showPanel(next: "chat" | ProfileTab) {
    setMode("paused");
    setPanel(next);
  }

  return (
    <Playback.Provider value={playback}>
      <header className="topbar simple-top">
        <div className="brand">
          <img className="brand-logo" src="./assets/kanburi-header.png" alt="勘ぶり。" width={140} height={28} />
          <span>富山駅 – 総曲輪・西町</span>
        </div>
        <div className="header-actions">
          <div className="conversation-date">
            <div className="map-date-host" ref={setDateHost} />
            {eventDay ? <span>イベントのみ</span> : <select aria-label="データの種類" value={plan.forecast ? "forecast" : "observed"}
              onChange={e => bridge.current?.day(date, e.target.value === "forecast")}>
              <option value="observed" disabled={!data.calendar.observed.has(date)}>実測</option>
              <option value="forecast" disabled={!data.calendar.predicted.has(date)}>予測</option>
            </select>}
          </div>
          {!eventDay && <span className="simple-kind">
            {date === data.calendar.today && "今日 · "}{ageLabel ? "推定" + ageLabel : "全体"} · {aggregate ? aggregate.label + " (" + aggregate.unit + ")" : "件/時"}
          </span>}
          <div className="conversation-actions">
            <button disabled={!!eventDay} type="button" className="layout-toggle profile-toggle" aria-expanded={profile}
              aria-label="都市プロファイル" onClick={() => profile ? setPanel(null) : showPanel("attributes")}>
              <Icon name="layers" /><span>都市プロファイル</span><span>詳細</span>
            </button>
            {actions}
          </div>
        </div>
      </header>
      <main className="workspace simple-map conversation" data-events-only={!!eventDay} data-asking={panel !== null} data-panel={panel}>
        {showWarning && <div className="forecast-warning" role="status">
          予測を読み込めませんでした。
          <button onClick={() => location.reload()}>再読み込み</button>
          <button onClick={() => setShowWarning(false)}>閉じる</button>
        </div>}
        <div className="observation-map">
          <PulseMap
            lightTheme
            cityPreload={cityPreload}
            controls={controls}
            sites={data.sites}
            samples={samples}
            mode="pulse"
            reduced={reducedMotion}
            weather={cityWeather(
              eventDay ? [] : day.weather.filter((row) => row.hourJst === hour),
              "observed",
            )}
            maxValue={Math.max(1, ...samples.map((row) => row.value ?? 0))}
            basemap={basemap}
            setBasemap={setBasemap}
            primary={eventDay || plan.areaIds && !profile ? undefined : places[0]}
            radius={panel === "context" ? radius : undefined}
            comparisonId={eventDay || plan.areaIds && !profile ? undefined : places[1]?.locationId}
            activeEvents={activeEvents}
            eventDate={displayDate}
            eventFocus={eventView?.focus}
            previewAreas={areas}
            selectSite={(id) => {
              if (eventDay) return;
              if (!profile) showPanel("chat");
              bridge.current?.pick(id, !profile);
            }}
            readingKind={plan.forecast && !aggregate ? "予測" : undefined}
            synthetic={data.synthetic}
            eventsOnly={!!eventDay}
            tram={{ stops: data.stops, network: data.network, feed: eventDay ? emptyFeed : day.feed, date: displayDate, hour }}
          />
          {!eventDay && !panel && (
            <button type="button" className="launch-copilot" aria-label="まちの動き" onClick={() => {
              focusSearch.current = true;
              showPanel("chat");
            }}>
              <span className="as-launch">
                <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/></svg>
                <b>まちの動き</b>場所や時間を入力して調べる
              </span>
              <span>まちの動き</span>
            </button>
          )}
        </div>
        <div ref={slot} className="assistant-slot" hidden={panel !== "chat"}>
          <MapDates.Provider value={{rows:schedule,date:eventDay,dialogue,nearbyRequest,load:import.meta.env.DEV ? setSchedule : undefined,
            show(day,focus) {
              setEventView(day ? {day,focus} : undefined);
              if(day){bridge.current?.cancelPending();setMode("paused");setPanel(null);}
            }}}>
          <DateHost.Provider value={dateHost}>
          <ConversationPanel
            data={data}
            open={panel === "chat"}
            committed={plan}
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
              else if (frame?.length) {
                if (slot.current?.querySelector(".as-panel")) pendingFrame.current = frame;
                else controls.current?.showPair(frame);
              }
            }}
          />
          </DateHost.Provider>
          </MapDates.Provider>
        </div>
        {profile && (
          <CityProfile
            data={data}
            plan={plan}
            hour={hour}
            aggregate={aggregate}
            samples={samples}
            events={activeEvents}
            tab={panel}
            chooseTab={setPanel}
            radius={radius}
            setRadius={setRadius}
            pick={(id) => bridge.current?.pick(id)}
            seek={(nextHour) => bridge.current?.seek(nextHour)}
            close={() => setPanel(null)}
          />
        )}
        <section className="simple-time" aria-label="地図の時間操作">
          {eventDay ? <>
            <span>{data.calendar.observed.has(eventDay)?"開催エリアを表示中":"この日の人流データはありません"}</span>
            {eventView?.focus && <button onClick={()=>{
              setEventView(undefined); nearbyRequest.current=true; showPanel("chat");
            }}>周辺の人通り</button>}
            <button onClick={()=>setEventView(undefined)}>人流に戻る</button>
          </> : <><PlaybackControls />
          <input
            type="range"
            min={first}
            title={`表示時間 ${first}時〜24時（JST）`}
            max={23}
            value={hour}
            aria-label="地図の時刻"
            onChange={e => {
              setMode("paused");
              bridge.current?.seek(Number(e.target.value));
            }}
          /></>}
        </section>
      </main>
    </Playback.Provider>
  );
}
