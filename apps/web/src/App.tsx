import { useEffect, useMemo, useState } from "react";
import type {
  AnalyticsResult, Event, Location, LocationContextResult, PedestrianCount, PedestrianDateSummary,
  PedestrianProfile, TramAccess, TramNetwork, TransitHourResponse, WeatherHour,
} from "../../../src/contracts/models.js";
import type { ReactNode } from "react";
import { ForecastView } from "./forecast/ForecastView.js";
import { useApi } from "./api/client.js";
import { averageSlots, difference, fmt, measuredSlots, slotAt, uniqueSources } from "./pulse/analysis.js";
import { initialBasemap } from "./pulse/basemaps.js";
import type { Basemap } from "./pulse/basemaps.js";
import { Drawer } from "./pulse/Drawer.js";
import type { Tab } from "./pulse/Drawer.js";
import { Calendar } from "./pulse/Calendar.js";
import type { DayEventEntry } from "./pulse/Calendar.js";
import { PulseMap } from "./pulse/PulseMap.js";
import type { Mode } from "./pulse/PulseMap.js";
import { Timeline } from "./pulse/Timeline.js";
import { Icon, Segment } from "./pulse/ui.js";
import { summarizeTramFeed, tramReferenceDate } from "./tram/analysis.js";
import type { TramMode } from "./tram/analysis.js";
import { TramPanel } from "./tram/TramPanel.js";
import { accessStops } from "./tram/TramAccessTab.js";

const params = new URLSearchParams(location.search);
const fixedDate = params.get("date");
const fixedHour = /^([0-9]|1[0-9]|2[0-3])$/.test(params.get("hour") ?? "") ? Number(params.get("hour")) : 12;
const reducedMotion = params.get("motion") === "reduce" || matchMedia("(prefers-reduced-motion: reduce)").matches;
const emptySites: readonly Location[] = [];
const dayModes = [["date", "日付実測"], ["weekday", "平日平均"], ["weekend_holiday", "土日祝平均"]] as const;
type DayMode = typeof dayModes[number][0];
const modes = [["pulse", "パルス波紋"], ["heat", "ヒートマップ"], ["difference", "差分ピン"], ["columns", "3D 柱"]] as const;
const classes: Record<string, string> = { observed: "実測", estimated: "推定", synthetic_fixture: "合成" };
const unavailable = "このスナップショットには準静的都市特徴量が含まれていません";
const sameDay = (date: string) => ({ dateFrom: date, dateTo: date });

export function App() {
  const [forecast, setForecast] = useState(params.get("view") === "forecast");
  const locations = useApi<AnalyticsResult<Location>>("locations", { locationType: "camera" });
  const sites = locations?.result?.items ?? emptySites;
  const synthetic = locations?.result?.dataClassification === "synthetic_fixture";
  const [mapChoice, setMapChoice] = useState<Basemap>();
  const [hour, setHour] = useState(fixedHour);
  const [primaryId, setPrimary] = useState("");
  useEffect(() => {
    const url = new URL(window.location.href);
    if (forecast) url.searchParams.set("view", "forecast");
    else url.searchParams.delete("view");
    window.history.replaceState(null, "", url);
    document.title = (forecast ? "人流予測" : "人流観測") + " | TOYAMA PULSE";
  }, [forecast]);
  const navigation = <>
    <div className="brand-mark" aria-hidden="true"><i /><i /><i /></div>
    <div className="brand"><strong>TOYAMA PULSE</strong><span>富山駅 – 総曲輪・西町</span></div>
    <nav className="section-switch" aria-label="画面切替">
      <button type="button" aria-pressed={!forecast} onClick={() => setForecast(false)}>
        <Icon name="pulse" /><b>PULSE · TRAM</b> 人流・路面電車</button>
      <button type="button" aria-pressed={forecast} onClick={() => setForecast(true)}>
        <Icon name="trend" /><b>FORECAST</b> 人流予測</button>
    </nav>
  </>;
  const common = { navigation, sites, hour, setHour, primaryId, setPrimary, mapChoice, setMapChoice };
  if (forecast) return <ForecastView {...common} synthetic={synthetic} date={params.get("view") === "forecast" ? fixedDate : null} reduced={reducedMotion}
    basemap={mapChoice ?? initialBasemap(params.get("basemap"), import.meta.env.VITE_DEFAULT_BASEMAP, synthetic)}
    loading={!locations} locationError={locations?.error} />;
  return <Pulse {...common} locations={locations} />;
}

export interface ViewState {
  navigation: ReactNode;
  sites: readonly Location[];
  hour: number;
  setHour: React.Dispatch<React.SetStateAction<number>>;
  primaryId: string;
  setPrimary: (id: string) => void;
  mapChoice?: Basemap;
  setMapChoice: (map: Basemap) => void;
}

function Pulse({ navigation, sites, hour, setHour, primaryId, setPrimary, mapChoice, setMapChoice, locations }:
  ViewState & { locations: ReturnType<typeof useApi<AnalyticsResult<Location>>> }) {
  const [mode, setMode] = useState<Mode>("pulse");
  const [dayMode, setDayMode] = useState<DayMode>("date");
  const [first, setFirst] = useState<0 | 5>(hour < 5 ? 0 : 5);
  const [playing, setPlaying] = useState(false);
  const [view, setView] = useState<"flat" | "tilted">("tilted");
  const [dateChoice, setDateChoice] = useState("");
  const [baselineChoice, setBaselineChoice] = useState("");
  const [otherId, setOther] = useState("");
  const [drawer, setDrawer] = useState(false);
  const [tab, setTab] = useState<Tab>("context");
  const [radius, setRadius] = useState<250 | 500>(250);
  const [showRange, setShowRange] = useState(false);
  const [showTram, setShowTram] = useState(true);
  const [tramMode, setTramMode] = useState<TramMode>("density");
  const [showTramAccess, setShowTramAccess] = useState(false);
  const [focusedStop, setFocusedStop] = useState<{ stop: Location; key: number }>();
  const [focusPoint, setFocusPoint] = useState<{ longitude: number; latitude: number; key: number }>();

  const venueLocations = useApi<AnalyticsResult<Location>>("locations", { locationType: "event_venue" });
  const eventsApi = useApi<AnalyticsResult<Event>>("events");
  const dates = useApi<AnalyticsResult<PedestrianDateSummary>>("pedestrian-dates");
  const venues = venueLocations?.result?.items ?? emptySites;
  const eventList = eventsApi?.result?.items ?? [];
  const dayList = dates?.result?.items ?? [];
  const date = dateChoice || dayList.find((entry) => entry.observedDateJst === fixedDate)?.observedDateJst ||
    dayList.find((entry) => entry.observedDateJst === "2026-06-13" && entry.validLocationCount)?.observedDateJst ||
    [...dayList].reverse().find((entry) => entry.validLocationCount)?.observedDateJst || dayList.at(-1)?.observedDateJst || "";
  const selectedDay = dayList.find((day) => day.observedDateJst === date);
  const baselineDate = baselineChoice || [...dayList].reverse().find((entry) => entry.observedDateJst < date &&
    entry.calendarDayType === selectedDay?.calendarDayType && entry.validLocationCount)?.observedDateJst ||
    [...dayList].reverse().find((entry) => entry.observedDateJst !== date && entry.validLocationCount)?.observedDateJst || date;
  const primary = sites.find((site) => site.locationId === primaryId) ?? sites.find((site) => site.locationId === "09") ?? sites[0];
  const other = sites.find((site) => site.locationId === otherId && site !== primary) ??
    sites.find((site) => site.areaId !== primary?.areaId) ?? sites.find((site) => site !== primary);

  const counts = useApi<AnalyticsResult<PedestrianCount>>("pedestrian-counts", sameDay(date), Boolean(date) && dayMode === "date");
  const baseline = useApi<AnalyticsResult<PedestrianCount>>("pedestrian-counts", sameDay(baselineDate),
    Boolean(baselineDate) && mode === "difference" && dayMode === "date" && baselineDate !== date);
  const profiles = useApi<AnalyticsResult<PedestrianProfile>>("pedestrian-profiles", { coreHoursOnly: false }, dayMode !== "date");
  const weather = useApi<AnalyticsResult<WeatherHour>>("weather-hourly", sameDay(date), Boolean(date) && dayMode === "date");
  const context = useApi<LocationContextResult>("location-context", { radiusM: radius }, Boolean(sites.length));
  const rows = useApi<AnalyticsResult<PedestrianCount>>("pedestrian-counts", { locationId: primary?.locationId, hourJst: hour },
    Boolean(primary) && drawer && tab === "details");
  const tramStops = useApi<AnalyticsResult<Location>>("locations", { locationType: "tram_stop" });
  const tramNetwork = useApi<AnalyticsResult<TramNetwork>>("transit-network");
  const tramDate = tramReferenceDate(date, dayMode, dayList);
  const tramHourly = useApi<AnalyticsResult<TransitHourResponse>>("transit-stop-hourly", { date: tramDate }, Boolean(tramDate));
  const primaryAccess = useApi<AnalyticsResult<TramAccess>>("location-tram-access", { cameraLocationId: primary?.locationId },
    Boolean(primary));
  const comparisonAccess = useApi<AnalyticsResult<TramAccess>>("location-tram-access", { cameraLocationId: other?.locationId },
    Boolean(other) && drawer && tab === "compare");
  const stops = tramStops?.result?.items ?? emptySites;
  const network = tramNetwork?.result?.items[0];
  const tramFeed = useMemo(() => summarizeTramFeed(tramHourly?.result?.items ?? []), [tramHourly?.result]);
  const primaryStops = useMemo(() => primaryAccess?.result && accessStops(primaryAccess.result.items, stops, tramFeed, hour),
    [primaryAccess?.result, stops, tramFeed, hour]);
  const otherStops = comparisonAccess?.result && accessStops(comparisonAccess.result.items, stops, tramFeed, hour);
  const tramReference = dayMode !== "date" && tramDate
    ? `${tramDate}（${dayMode === "weekday" ? "平日" : "土日祝"}予定）` : undefined;

  const [slots, comparisonSlots, holidaySlots] = useMemo(() => {
    if (dayMode === "date") {
      const current = measuredSlots(counts?.result?.items ?? []);
      return [current, baselineDate === date ? current : measuredSlots(baseline?.result?.items ?? []), current];
    }
    const weekdays = averageSlots(profiles?.result?.items ?? [], "weekday");
    const holidays = averageSlots(profiles?.result?.items ?? [], "weekend_holiday");
    return [dayMode === "weekday" ? weekdays : holidays, weekdays, holidays];
  }, [dayMode, counts?.result, baseline?.result, profiles?.result, baselineDate, date]);

  const samples = useMemo(() => sites.map((site) => ({
    site, value: slotAt(slots, site, hour).value,
    change: difference(slotAt(holidaySlots, site, hour).value, slotAt(comparisonSlots, site, hour).value),
  })), [sites, slots, hour, comparisonSlots, holidaySlots]);

  const maximum = Math.max(1, ...samples.map(({ value }) => value ?? 0));
  const maxValue = Math.ceil(maximum / Math.pow(10, Math.floor(Math.log10(maximum)))) * Math.pow(10, Math.floor(Math.log10(maximum)));
  const classification = counts?.result?.dataClassification ?? profiles?.result?.dataClassification ??
    dates?.result?.dataClassification ?? locations?.result?.dataClassification;
  const synthetic = classification === "synthetic_fixture";
  const classNames = (typeof classification === "string" ? [classification] : classification ?? []).map((type) => classes[type] ?? type);
  const basemap = mapChoice ?? initialBasemap(params.get("basemap"), import.meta.env.VITE_DEFAULT_BASEMAP, synthetic);
  const activeEvents = useMemo<DayEventEntry[]>(() => {
    if (dayMode !== "date" || !date) return [];
    const venueById = new Map(venues.map((v) => [v.locationId, v]));
    const out: DayEventEntry[] = [];
    for (const event of eventList) {
      const venue = venueById.get(event.venueLocationId);
      for (const session of event.sessions) {
        if (session.dateJst === date) out.push({ event, session, venue });
      }
    }
    return out;
  }, [dayMode, date, eventList, venues]);

  const answers = [locations, venueLocations, eventsApi, dates, counts, baseline, profiles, weather, context, rows,
    tramStops, tramNetwork, tramHourly, primaryAccess, comparisonAccess];
  const errors = [...new Set(answers.flatMap((answer) => answer?.error ? [answer.error] : []))];
  const sources = uniqueSources(answers.flatMap((answer) => answer?.result?.provenance ?? []));
  const hourlyWeather = weather?.result?.items?.filter((reading) => reading.hourJst === hour) ?? [];
  const readWeather = (key: string) => hourlyWeather.find((reading) => reading.metricKey === key);
  const rain = readWeather("precipitation_mm")?.value;
  const label = readWeather("weather_label")?.rawValue ??
    ((rain ?? 0) > 0 ? "雨" : (readWeather("sunshine_hours")?.value ?? 0) > 0 ? "日照あり" : "—");
  const temperature = readWeather("air_temperature_c")?.value;
  const weatherIcon = /雨|雪|みぞれ/.test(label) ? "rain" : /晴|日照/.test(label) ? "sun" : "cloud";
  const openSite = (id: string) => { setPrimary(id); setShowRange(true); setDrawer(true); };
  const focusVenue = (venue: Location) => setFocusPoint({ longitude: venue.longitude, latitude: venue.latitude, key: Date.now() });
  const focusStop = (stop: Location) => {
    setShowTram(true);
    setDrawer(false);
    setFocusedStop((previous) => ({ stop, key: (previous?.key ?? 0) + 1 }));
  };

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => setHour((current) => current === 23 ? first : current + 1), 850);
    return () => window.clearInterval(timer);
  }, [playing, first]);

  useEffect(() => {
    if (!drawer) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setDrawer(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [drawer]);

  return <>
    <header className="topbar">
      {navigation}
      <div className="header-actions">
        <button type="button" className="detail-toggle" aria-expanded={drawer} disabled={!primary}
          onClick={() => { if (!drawer) setTab("context"); setDrawer(!drawer); }}>
          <Icon name="layers" />{drawer ? "詳細を閉じる" : "都市プロファイル／詳細を開く"}</button>
        {!!classNames.length && <span className="classification" aria-label="データ区分" title={String(classification)}>
          <i />{classNames.join(" / ")}</span>}
      </div>
    </header>
    {errors.map((error) => <p key={error} className="api-error" role="alert">{error}</p>)}
    <main className="workspace">
      <aside className="sidebar" aria-label="地図の表示設定">
        <section className="sidebar-title"><h1>人流の鼓動を可視化</h1><p>観測地点ごとの通行量を時間帯で比較</p></section>
        <section>
          <div className="section-heading"><h2>日付と天候</h2><span>{hour} 時台</span></div>
          <details className="date-card" open>
            <summary>
              <div className="date-line"><Icon name="calendar" />
                <strong>{dayMode === "date" ? date || "観測日を取得中…" : dayModes.find(([key]) => key === dayMode)?.[1]}</strong>
                {dayMode === "date" && selectedDay && <span>（{selectedDay.dayOfWeekJa}{selectedDay.isNationalHoliday ? "・祝" : ""}）</span>}
                <Icon name="chevron" />
              </div>
              <div className="weather-line"><span className={`weather-icon ${weatherIcon}`}><Icon name={weatherIcon} /></span>
                {dayMode === "date" ? <><span>{label}</span><b>{fmt(temperature, "℃")}</b>
                  <span className="rain-reading">降水 {rain == null ? "—" : `${rain.toFixed(1)} mm`}</span></> :
                  <span>対象日の時間帯別平均</span>}
              </div>
            </summary>
            <div className="date-options">
              <Segment<DayMode> label="集計方法" options={dayModes} value={dayMode} choose={setDayMode} />
              {dayMode === "date" && (
                <>
                  <Calendar days={dayList} events={eventList} venues={venues} selectedDate={date} baselineDate={baselineDate}
                    onSelect={(picked) => setDateChoice(picked)} onFocusVenue={focusVenue} />
                  <label>比較基準日<select aria-label="比較基準日" value={baselineDate} onChange={(event) => setBaselineChoice(event.target.value)}>
                    {[...dayList].reverse().map((day) => <option key={day.observedDateJst} value={day.observedDateJst}>
                      {day.observedDateJst}（{day.dayOfWeekJa}）</option>)}
                  </select></label>
                </>
              )}
            </div>
          </details>
        </section>
        <section>
          <h2>表示モード</h2>
          <div className="mode-grid" role="group" aria-label="表示モード">
            {modes.map(([id, name]) => <button key={id} type="button" aria-pressed={mode === id} onClick={() => {
              setMode(id);
              if (id === "columns") setView("tilted");
            }}><Icon name={id} />{name}</button>)}
          </div>
          <div className="view-row"><h2>視点</h2>
            <Segment<"flat" | "tilted"> label="地図の視点" value={view} options={[["flat", "2D"], ["tilted", "2.5D"]]} choose={setView} />
          </div>
        </section>
        <section className="legend">
          <h2>凡例</h2>
          <div><i className="legend-pulse"><Icon name="pulse" /></i><b>{modes.find(([id]) => id === mode)?.[1]}</b>
            <span>{mode === "difference" ? "比較基準との差" : `0–${fmt(maxValue)} 人 / 時`}</span></div>
          <div className={`legend-ramp ${mode === "difference" ? "diff" : ""}`} aria-hidden="true">
            <div className="ramp-bar" />
            <div className="ramp-scale">
              {mode === "difference"
                ? <><span>減少</span><span>±10%</span><span>+55%</span><span>+120%+</span></>
                : <><span>0</span><span>{fmt(Math.round(maxValue * 0.35))}</span><span>{fmt(maxValue)}+</span></>}
            </div>
          </div>
          <div><i className="legend-zero" /><b>実測 0</b><span>計測値がゼロ</span></div>
          <div><i className="legend-missing" /><b>未計測（null）</b><span>計測値なし</span></div>
          {mode === "heat" && <p>正の通過量を定点の熱量で表示。地点間は非補間。</p>}
          {mode === "difference" && <p>{dayMode === "date" ? `${date} − ${baselineDate}` : "土日祝平均 − 平日平均"}</p>}
        </section>
        <TramPanel show={showTram} setShow={setShowTram} mode={tramMode} setMode={setTramMode}
          accessLine={showTramAccess} setAccessLine={setShowTramAccess} hasCamera={Boolean(primary)}
          network={network} feed={tramFeed} reference={tramReference} />
        <section className="context-controls">
          <div className="ring-row">
            <label><input type="checkbox" checked={showRange} onChange={(event) => setShowRange(event.target.checked)} />選択地点の集計圏リング</label>
            <span className="ring-distance">直線距離</span>
            <Segment<250 | 500> label="リングの半径" value={radius} options={[[250, "250m"], [500, "500m"]]} choose={(value) => { setRadius(value); setShowRange(true); }} />
          </div>
        </section>
      </aside>
      {locations?.result && sites.length ? <PulseMap sites={sites} samples={samples} mode={mode} tilted={view === "tilted"}
        reduced={reducedMotion} maxValue={maxValue} basemap={basemap} setBasemap={setMapChoice}
        primary={drawer || showRange || (showTram && showTramAccess) ? primary : undefined}
        comparisonId={drawer && tab === "compare" ? other?.locationId : undefined} radius={showRange ? radius : undefined}
        activeEvents={activeEvents} focusPoint={focusPoint} selectSite={openSite} synthetic={synthetic}
        tram={{ show: showTram, mode: tramMode, stops, network, feed: tramFeed, date: tramDate, hour,
          access: showTramAccess ? primaryStops : undefined, accessRadius: radius, focus: focusedStop }} /> :
        <section className="map-frame map-empty" aria-label="観測地点の地図">{locations?.result ? "観測地点はありません。" : "観測地点を取得中…"}</section>}
      <Timeline sites={sites} slots={slots} weather={weather?.result?.items} hour={hour} first={first} setHour={setHour}
        tram={{ feed: tramFeed, network, stops, reference: tramReference, show: showTram }}
        setFirst={(value) => { setFirst(value); setHour((current) => Math.max(current, value)); }} playing={playing} setPlaying={setPlaying} />
      {drawer && primary && <Drawer tab={tab} chooseTab={setTab} close={() => setDrawer(false)} site={primary} other={other} sites={sites}
        choose={setPrimary} chooseOther={setOther} radius={radius} setRadius={setRadius} contexts={context?.result?.items}
        contextsAvailable={!context?.result?.notes.includes(unavailable)} primarySlot={slotAt(slots, primary, hour)}
        otherSlot={other ? slotAt(slots, other, hour) : { value: null, quality: "" }} samples={samples} hour={hour}
        rows={rows?.result} sources={sources} basemap={basemap}
        tram={{ primaryStops, otherStops, feed: tramFeed, focusStop }} />}
    </main>
  </>;
}
