import { Playback, usePlayback } from "./pulse/Playback.js";
import { cityWeather, usableReadings } from "./pulse/weather.js";
import { useEffect, useMemo, useState } from "react";
import type {
  AnalyticsResult, Event, Location, LocationContextResult, PedestrianCount,
  PedestrianProfile, TramAccess, TramNetwork, TransitHourResponse, WeatherHour,
} from "../../../src/contracts/models.js";
import type { ForecastResponse } from "../../../src/contracts/forecast.js";
import { isIsoDate } from "../../../src/contracts/dates.js";
import { ForecastPanel, ForecastMapTitle } from "./forecast/ForecastView.js";
import type { ForecastLayer } from "./forecast/ForecastView.js";
import { forecastAreas } from "./forecast/areas.js";
import type { ForecastTarget } from "./forecast/areas.js";
import { ForecastTimeline } from "./forecast/ForecastTimeline.js";
import { displayForecastDays, isBacktestDay, withCameraReadings } from "./forecast/analysis.js";
import { useDayCounts, usePedestrianCalendar } from "./api/pedestrian-month.js";
import { useApi, usePreviewLogout, VERSION_CHANGED } from "./api/client.js";
import { averageSlots, difference, fmt, measuredSlots, slotAt, uniqueSources } from "./pulse/analysis.js";
import { initialBasemap } from "./pulse/basemaps.js";
import type { Basemap } from "./pulse/basemaps.js";
import { ageLabels } from "../../../src/passages/attributes.js";
import { AgePicker } from "./pulse/PairComparison.js";
import { ageSlots, useAttributes } from "./pulse/attributes.js";
import { Drawer } from "./pulse/Drawer.js";
import type { Tab } from "./pulse/Drawer.js";
import { Calendar } from "./pulse/Calendar.js";
import type { DayEventEntry } from "./pulse/Calendar.js";
import { areaCamera, type MapFocus } from "./pulse/geometry.js";
import { PulseMap } from "./pulse/PulseMap.js";
import type { Mode } from "./pulse/PulseMap.js";
import { Timeline } from "./pulse/Timeline.js";
import { Icon, Segment } from "./pulse/ui.js";
import { summarizeTramFeed, tramReferenceDate } from "./tram/analysis.js";
import type { TramMode } from "./tram/analysis.js";
import { TramPanel } from "./tram/TramPanel.js";
import { accessStops } from "./tram/TramAccessTab.js";

const params = new URLSearchParams(location.search);
const teamPreview = import.meta.env.VITE_TEAM_PREVIEW === "true";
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

const emptyHours = Array<number | null>(24).fill(null);

export function App() {
  const logout = usePreviewLogout();
  const locations = useApi<AnalyticsResult<Location>>("locations", { locationType: "camera" });
  const sites = locations?.result?.items ?? emptySites;
  const [mapChoice, setMapChoice] = useState<Basemap>();
  const [primaryId, setPrimary] = useState("");
  const [forecastArea, setForecastArea] = useState<string | null>("1");
  const [today] = useState(() => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date()));
  const { dates, cache, prefetch, reload } = usePedestrianCalendar();
  const dayList = dates?.result?.items ?? [];
  const [selectedDate, setDate] = useState(isIsoDate(fixedDate) ? fixedDate : undefined);
  const latest = teamPreview ? [...dayList].reverse().find(day => day.validLocationCount > 0) : undefined;
  const date = selectedDate ?? latest?.observedDateJst ?? today;
  const snapshot = teamPreview ? dates : undefined;
  const dateReady = !teamPreview || Boolean(snapshot?.version);
  const showForecast = !teamPreview || dates?.result?.dataClassification === "observed";
  const [layer, setLayer] = useState<ForecastLayer>("predicted");
  const forecast = useApi<ForecastResponse>("forecast", undefined, showForecast, snapshot);
  const days = useMemo(() => displayForecastDays(forecast?.result?.days ?? []), [forecast?.result]);
  const forecastDates = useMemo(() => days.map(day => day.day), [days]);
  const [mode, setMode] = useState<Mode>("pulse");
  const [dayMode, setDayMode] = useState<DayMode>("date");
  const [first, setFirst] = useState<0 | 5>(0);
  const [view, setView] = useState<"flat" | "tilted">("tilted");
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
  const [focusPoint, setFocusPoint] = useState<MapFocus>();

  const venueLocations = useApi<AnalyticsResult<Location>>("locations", { locationType: "event_venue" });
  const eventsApi = useApi<AnalyticsResult<Event>>("events");
  const venues = venueLocations?.result?.items ?? emptySites;
  const eventList = eventsApi?.result?.items ?? [];
  const published = dayMode === "date" ? days.find(day => day.day === date) : undefined;
  const counts = useDayCounts(cache, date, dateReady && dayMode === "date");
  const [observedOnly, setObservedOnly] = useState(false);
  const [selectedAge, setSelectedAge] = useState<number | null>(null);
  const age = dayMode === "date" ? selectedAge : null;
  const ageLabel = age === null ? undefined : ageLabels[age];
  const forecastDay = useMemo(() => {
    if (!published?.sites.some(row => sites.some(s => s.locationId === row.locationId))) return;
    return counts?.result ? withCameraReadings(published, counts.result.items) : published;
  }, [published, sites, counts?.result]);
  const daily = observedOnly || age !== null ? undefined : forecastDay;
  const playback = usePlayback(fixedHour, daily ? 0 : first, reducedMotion);
  const { hour, seek } = playback;
  const model = daily?.models[0];
  const mapMode = daily && layer === "error" ? "difference" : daily && mode === "difference" ? "pulse" : mode;
  const chooseLayer = (value: ForecastLayer) => {
    setLayer(value);
    if (value !== "error" && mode === "difference") setMode("pulse");
  };
  const chooseDate = (value: string) => {
    setDate(value);
    setObservedOnly(false);
    if (forecastDates.includes(value)) setSelectedAge(null);
    setLayer("predicted");
    if (mode === "difference") setMode("pulse");
    playback.setMode(reducedMotion ? "paused" : "fixed");
    seek(hour);
  };
  const selectedDay = dayList.find((day) => day.observedDateJst === date);
  const baselineDate = baselineChoice || [...dayList].reverse().find((entry) => entry.observedDateJst < date &&
    entry.calendarDayType === selectedDay?.calendarDayType && entry.validLocationCount)?.observedDateJst ||
    [...dayList].reverse().find((entry) => entry.observedDateJst !== date && entry.validLocationCount)?.observedDateJst || date;
  const primary = sites.find((site) => site.locationId === primaryId) ?? sites.find((site) => site.locationId === (daily ? "07" : "09")) ?? sites[0];
  const other = sites.find((site) => site.locationId === otherId && site !== primary) ??
    sites.find((site) => site.areaId !== primary?.areaId) ?? sites.find((site) => site !== primary);

  const areas = useMemo(() => daily ? forecastAreas(sites, daily.sites) : [], [daily, sites]);
  const area = forecastArea ? areas.find(item => item.areaId === forecastArea) ?? areas[0] : undefined;
  const reading = daily?.sites.find(row => row.locationId === primary?.locationId);
  const target: ForecastTarget | undefined = area ?? (primary && {
    areaId: primary.areaId, locationId: primary.locationId, name: primary.displayName,
    predictions: reading?.predictions.latest ?? emptyHours, observations: reading?.observations ?? null,
  });
  const needsBaseline = !daily && mode === "difference" && dayMode === "date" && baselineDate !== date;
  const baseline = useDayCounts(cache, baselineDate, needsBaseline && age === null);
  const ageRows = useApi<AnalyticsResult<PedestrianCount>>("pedestrian-counts", sameDay(date),
    dateReady && age !== null, snapshot);
  const ageBaseline = useApi<AnalyticsResult<PedestrianCount>>("pedestrian-counts", sameDay(baselineDate),
    dateReady && age !== null && needsBaseline, snapshot);
  const profiles = useApi<AnalyticsResult<PedestrianProfile>>("pedestrian-profiles", { coreHoursOnly: false }, dateReady && dayMode !== "date", snapshot);
  const weather = useApi<AnalyticsResult<WeatherHour>>("weather-hourly", sameDay(date), dateReady && dayMode === "date", snapshot);
  const context = useApi<LocationContextResult>("location-context", { radiusM: radius }, Boolean(sites.length));
  const rows = useApi<AnalyticsResult<PedestrianCount>>("pedestrian-counts", { locationId: primary?.locationId, hourJst: hour },
    dateReady && Boolean(primary) && drawer && tab === "details", snapshot);
  const compareObserved = tab === "compare" && (!daily || layer === "observed") && dayMode === "date";
  const openMeasurements = () => {
    if (daily && primary) setPrimary(primary.locationId);
    setObservedOnly(true);
  };
  const setAge = (value: number | null) => {
    openMeasurements();
    setSelectedAge(value);
  };
  const attributes = useAttributes(primary, date, hour,
    dateReady && dayMode === "date" && drawer && (tab === "attributes" || compareObserved),
    compareObserved ? other : undefined, age, setAge, snapshot);
  const tramStops = useApi<AnalyticsResult<Location>>("locations", { locationType: "tram_stop" });
  const tramNetwork = useApi<AnalyticsResult<TramNetwork>>("transit-network");
  const tramDate = tramReferenceDate(date, dayMode, dayList);
  // Local snapshots only materialize schedules for their observation dates.
  const hasSchedule = dayList.some(day => day.observedDateJst === tramDate);
  const tramHourly = useApi<AnalyticsResult<TransitHourResponse>>("transit-stop-hourly", { date: tramDate }, hasSchedule, snapshot);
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
      if (age !== null) {
        const current = ageSlots(ageRows?.result?.items ?? [], date, sites, age);
        const previous = baselineDate === date ? current : ageSlots(ageBaseline?.result?.items ?? [], baselineDate, sites, age);
        return [current, previous, current];
      }
      const current = measuredSlots(counts?.result?.items ?? []);
      return [current, baselineDate === date ? current : measuredSlots(baseline?.result?.items ?? []), current];
    }
    const weekdays = averageSlots(profiles?.result?.items ?? [], "weekday");
    const holidays = averageSlots(profiles?.result?.items ?? [], "weekend_holiday");
    return [dayMode === "weekday" ? weekdays : holidays, weekdays, holidays];
  }, [dayMode, counts?.result, baseline?.result, profiles?.result, baselineDate, date, age, ageRows, ageBaseline, sites]);

  const samples = useMemo(() => {
    if (daily) {
      const rows = new Map(daily.sites.map(row => [row.locationId, row]));
      return sites.map(site => {
        const row = rows.get(site.locationId);
        const predicted = row?.predictions.latest[hour] ?? null;
        const actual = row?.observations?.[hour] ?? null;
        return { site, value: layer === "observed" ? actual : predicted, change: difference(predicted, actual) };
      });
    }
    return sites.map((site) => ({
      site, value: slotAt(slots, site, hour).value,
      ageLabel, quality: ageLabel && (!ageRows ? "取得中" : ageRows.error ? "取得失敗" : slotAt(slots, site, hour).quality),
      change: difference(slotAt(holidaySlots, site, hour).value, slotAt(comparisonSlots, site, hour).value),
    }));
  }, [sites, slots, hour, comparisonSlots, holidaySlots, daily, layer, ageLabel, ageRows]);
  const readingKind = !daily ? undefined : layer === "observed" ? "実測" : layer === "error" ? "予測差" : "予測";
  const currentSlot = (site: Location) => !daily ? slotAt(slots, site, hour) : {
    value: samples.find(s => s.site === site)?.value ?? null, quality: layer === "observed" ? "実測" : "予測",
  };

  const maximum = Math.max(1, ...samples.map(({ value }) => value ?? 0));
  const maxValue = Math.ceil(maximum / Math.pow(10, Math.floor(Math.log10(maximum)))) * Math.pow(10, Math.floor(Math.log10(maximum)));
  const classification = counts?.result?.dataClassification ?? profiles?.result?.dataClassification ??
    dates?.result?.dataClassification ?? locations?.result?.dataClassification;
  const synthetic = classification === "synthetic_fixture";
  const classNames = (typeof classification === "string" ? [classification] : classification ?? []).map((type) => classes[type] ?? type);
  const initialMap = initialBasemap(params.get("basemap"), import.meta.env.VITE_DEFAULT_BASEMAP, synthetic);
  // Classification arrives asynchronously. Follow it until a background is chosen.
  const [cityOverride, setCity] = useState<boolean>();
  const city = cityOverride ?? (initialMap === "city-3d");
  const [cityView, setCityView] = useState<"flat" | "tilted">("tilted");
  const background = mapChoice ?? (initialMap === "city-3d" ? "gsi-photo" : initialMap);
  const basemap = city ? "city-3d" : background;
  // A multi-hour comparison or a forecast must never colour a single observed hour.
  const crowd = useMemo(() => {
    const day = attributes.report?.current;
    if (tab !== "attributes" || age !== null || !city || synthetic || mapMode === "difference" || (daily && layer !== "observed") ||
        attributes.end !== hour + 1 || !day?.counts || !day.total || day.total !== currentSlot(primary).value) return;
    return { locationId: primary.locationId, colors: attributes.colors, counts: day.counts };
  }, [tab, age, city, synthetic, mapMode, daily, layer, attributes.end, attributes.report, attributes.colors, hour, primary, samples]);
  const activeView = city ? cityView : view;
  const changeView = city ? setCityView : setView;
  function chooseMap(next: Basemap) {
    if (next === "city-3d") setCityView("tilted");
    else setMapChoice(next);
    setCity(next === "city-3d");
  }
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

  const answers = [locations, venueLocations, eventsApi, dates, counts, baseline, profiles, weather, context, rows, attributes.rows, attributes.otherRows, ageRows, ageBaseline,
    tramStops, tramNetwork, tramHourly, primaryAccess, comparisonAccess];
  const errors = [...new Set([...answers, teamPreview ? forecast : undefined].flatMap((answer) => answer?.error ? [answer.error] : []))];
  const mismatched = errors.includes(VERSION_CHANGED);
  const canReload = mismatched || dates?.error || counts?.error || baseline?.error || (teamPreview && forecast?.error);
  // Warm Lambda environments can lag a publication for 60 seconds. Retry once per index.
  useEffect(() => {
    if (!mismatched) return;
    const timer = window.setTimeout(reload, 65_000);
    return () => window.clearTimeout(timer);
  }, [mismatched, reload]);

  const sources = uniqueSources(answers.flatMap((answer) => answer?.result?.provenance ?? []));
  const hourlyWeather = useMemo(() => usableReadings(weather?.result?.items?.filter(
    row => row.observedDateJst === date && row.hourJst === hour) ?? []), [weather?.result, date, hour]);
  const weatherMode = dayMode !== "date" ? "average" : daily && layer === "predicted" ? "forecast" : "observed";
  const rainForecast = daily?.rain?.[hour];
  const scene = useMemo(() => cityWeather(hourlyWeather, weatherMode, rainForecast), [hourlyWeather, weatherMode, rainForecast]);
  const temperature = hourlyWeather.find(row => row.metricKey === "air_temperature_c")?.value;
  const weatherIcon = scene.effect === "snow" || scene.effect === "sleet" ? "snow" :
    scene.intensity ? "rain" : scene.effect === "sun" ? "sun" : "cloud";
  const selectMode = (id: Mode) => {
    if (daily && id === "difference") setLayer("error");
    else {
      setMode(id);
      if (daily && layer === "error") setLayer("predicted");
      if (id === "columns") changeView("tilted");
    }
  };
  const openSite = (id: string) => {
    setPrimary(id);
    if (daily) setForecastArea(null);
    else { setShowRange(true); setDrawer(true); }
  };
  const focusVenue = (venue: Location) => setFocusPoint({ center: [venue.longitude, venue.latitude] });
  const chooseArea = (id: string) => {
    setForecastArea(id);
    setFocusPoint(areaCamera(sites, id));
  };
  const chooseSite = (id: string, select: (id: string) => void) => {
    select(id);
    const site = sites.find(item => item.locationId === id);
    if (site) setFocusPoint({ center: [site.longitude, site.latitude], zoom: 17.5, drawer });
  };
  const focusStop = (stop: Location) => {
    setShowTram(true);
    setDrawer(false);
    setFocusedStop((previous) => ({ stop, key: (previous?.key ?? 0) + 1 }));
  };

  useEffect(() => {
    if (hour < 5) setFirst(0);
  }, [hour]);


  useEffect(() => {
    if (!drawer) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setDrawer(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [drawer]);

  return <Playback.Provider value={playback}>
    <header className="topbar">
      <div className="brand-mark" aria-hidden="true"><i /><i /><i /></div>
      <div className="brand"><strong>TOYAMA PULSE</strong><span>富山駅 – 総曲輪・西町</span></div>
      <div className="header-actions">
        <button type="button" className="detail-toggle" aria-expanded={drawer} disabled={!primary}
          aria-label={drawer ? "詳細を閉じる" : "都市プロファイル／詳細を開く"}
          onClick={() => { if (!drawer) setTab("context"); setDrawer(!drawer); }}>
          <Icon name="layers" />{drawer ? "詳細を閉じる" : <><span>都市プロファイル／</span>詳細を開く</>}</button>
        {!!classNames.length && <span className="classification" aria-label="データ区分" title={String(classification)}>
          <i />{synthetic ? "合成データ" : daily?.recalculated ? "過去検証" : daily ? "人流予測" : classNames.join(" / ")}</span>}
        {logout && <button type="button" className="preview-logout" onClick={logout}>ログアウト</button>}
      </div>
    </header>
    {errors.length > 0 && <div className="api-error">
      {errors.map(error => <p key={error} role="alert">{error}</p>)}
      {canReload && <button type="button" onClick={reload}>人流を再取得</button>}
    </div>}
    <main className="workspace" data-forecast={Boolean(daily)} data-comparing={drawer && compareObserved}>
      <aside className="sidebar" aria-label="地図の表示設定">
        <section className="day-settings">
          <div className="section-heading"><h1>人流と路面電車</h1><span>{hour} 時台</span></div>
          {dayMode === "date" && (!daily || selectedDay?.validLocationCount) ? <div className="age-filter">
            <AgePicker label="地図の年代" attributes={attributes} />
            <button type="button" disabled={!other} onClick={() => {
              openMeasurements();
              setTab("compare");
              setDrawer(true);
            }}>2地点を比較</button>
            {daily && <small>年代選択・2地点比較は実測に切り替わります</small>}
            {!daily && forecastDay && <button type="button" onClick={() => {
              setSelectedAge(null);
              setObservedOnly(false);
              setDrawer(false);
            }}>予測表示に戻る</button>}
            {ageLabel && <small role="status">{ageRows?.error ? "年代別の取得に失敗" : !ageRows ? "年代別を取得中…" :
              "推定" + ageLabel + " · 延べ通過件数 / 時 · 分類可能な地点のみ。カレンダーは全体の日計"}</small>}
          </div> : null}
          <details className="date-card" open>
            <summary>
              <div className="date-line"><Icon name="calendar" />
                <strong>{dayMode === "date" ? date : dayModes.find(([key]) => key === dayMode)?.[1]}</strong>
                {dayMode === "date" && date === today && <span>今日</span>}
                {dayMode === "date" && selectedDay && <span>（{selectedDay.dayOfWeekJa}{selectedDay.isNationalHoliday ? "・祝" : ""}）</span>}
                <Icon name="chevron" />
              </div>
              <div className="weather-line"><span className={`weather-icon ${weatherIcon}`}><Icon name={weatherIcon} /></span>
                {weatherMode === "average" ? <span>対象日の時間帯別平均</span>
                  : weatherMode === "forecast" ? <span>{scene.amount == null ? "降水予報なし" : `降水予報 ${scene.amount.toFixed(1)} mm`}</span>
                  : !hourlyWeather.length ? <span>気象観測なし</span>
                  : <><span>{scene.source === "なし" || scene.effect === "neutral" ? "気温" : scene.label}</span><b>{fmt(temperature, "℃")}</b>
                  <span className="rain-reading">降水 {scene.amount == null ? "—" : `${scene.amount.toFixed(1)} mm`}</span></>}
              </div>
            </summary>
            <div className="date-options">
              <Segment<DayMode> label="集計方法" options={daily ? [["date", "日付別"], ...dayModes.slice(1)] : dayModes} value={dayMode} choose={setDayMode} />
              {dayMode === "date" && (
                <>
                  <Calendar days={dayList} events={eventList} venues={venues} selectedDate={date} baselineDate={daily ? "" : baselineDate}
                    today={today} forecastDates={forecastDates}
                    backtestDates={days.filter(isBacktestDay).map(day => day.day)}
                    onSelect={chooseDate} onBrowseMonth={prefetch} onFocusVenue={focusVenue} />
                  {!daily && dayList.length > 0 && <label>差分ピンの比較基準日<select aria-label="比較基準日" value={baselineDate} onChange={(event) => setBaselineChoice(event.target.value)}>
                    {[...dayList].reverse().map((day) => <option key={day.observedDateJst} value={day.observedDateJst}>
                      {day.observedDateJst}（{day.dayOfWeekJa}）</option>)}
                  </select></label>}
                </>
              )}
            </div>
          </details>
        </section>
        {!forecastDay && age === null && showForecast && dayMode === "date" && (
          <section className="forecast-note">
            <p role="status">{!forecast ? "予測を確認中…" : forecast.error ? "人流予測を読み込めませんでした。"
              : published ? "予測と地図で一致する地点がありません。"
              : (dates?.result && !selectedDay ? "実測未着 · " : "") + "予測未発行"}</p>
            {days.length > 0 && !published && <button type="button" onClick={() => chooseDate(days[0].day)}>
              {days[0].day} の予測を開く</button>}
          </section>
        )}
        <section>
          <h2>表示モード</h2>
          <div className="mode-grid" role="group" aria-label="表示モード">
            {modes.map(([id, name]) => <button key={id} type="button" aria-pressed={mapMode === id} onClick={() => selectMode(id)}><Icon name={id} />{name}</button>)}
          </div>
          <div className="view-row"><h2>背景</h2>
            <Segment<"map" | "city"> label="背景モデル" value={city ? "city" : "map"}
              options={[["map", background === "offline-grid" ? "グリッド" : "地理院地図"], ["city", "3D街並み"]]}
              choose={id => { if (city !== (id === "city")) chooseMap(id === "city" ? "city-3d" : background); }} />
          </div>
          <div className="view-row"><h2>視点</h2>
            <Segment<"flat" | "tilted"> label="地図の視点" value={activeView} options={[["flat", city ? "真上" : "2D"], ["tilted", city ? "斜め" : "2.5D"]]} choose={changeView} />
          </div>
        </section>
        <section className="legend">
          <h2>凡例{ageLabel && " · 推定" + ageLabel}</h2>
          <div><i className="legend-pulse"><Icon name="pulse" /></i><b>{modes.find(([id]) => id === mapMode)?.[1]}</b>
            <span>{mapMode === "difference" ? (daily ? "予測 − 実測" : "比較基準との差") : `0–${fmt(maxValue)} ${ageLabel ? "件" : "人"} / 時`}</span></div>
          <div className={`legend-ramp ${mapMode === "difference" ? "diff" : ""}`} aria-hidden="true">
            <div className="ramp-bar" />
            <div className="ramp-scale">
              {mapMode === "difference"
                ? <><span>減少</span><span>±10%</span><span>+55%</span><span>+120%+</span></>
                : <><span>0</span><span>{fmt(Math.round(maxValue * 0.35))}</span><span>{fmt(maxValue)}+</span></>}
            </div>
          </div>
          <div><i className="legend-zero" /><b>{daily ? "0 人" : "実測 0"}</b><span>{readingKind ?? "通過数"}がゼロ</span></div>
          <div><i className="legend-missing" /><b>データなし</b><span>対象の値なし</span></div>
          {mapMode === "heat" && <p>正の通過量を定点の熱量で表示。地点間は非補間。</p>}
          {mapMode === "difference" && <p>{daily ? "赤は過大予測、青は過小予測" : dayMode === "date" ? `${date} − ${baselineDate}` : "土日祝平均 − 平日平均"}</p>}
        </section>
        <TramPanel scheduleMissing={Boolean(dates?.result) && !hasSchedule} show={showTram} setShow={setShowTram} mode={tramMode} setMode={setTramMode}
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
      <div className={daily ? "forecast-map" : "observation-map"} data-layer={daily && layer}>
        {daily && model && target && <div>
          <ForecastPanel day={daily} days={days} sites={sites} areas={areas} selected={target}
            hour={hour} model={model} layer={layer} setLayer={chooseLayer}
            setArea={chooseArea} setPrimary={id => chooseSite(id, openSite)} synthetic={synthetic} basemap={basemap} />
          <ForecastMapTitle day={daily} hour={hour} model={model} layer={layer}
            available={samples.filter(s => (layer === "error" ? s.change.delta : s.value) !== null).length} total={sites.length} />
        </div>}
        {locations?.result && sites.length ? <PulseMap weather={scene} sites={sites} samples={samples} crowd={crowd} mode={mapMode} readingKind={readingKind} tilted={activeView === "tilted"}
          reduced={reducedMotion} maxValue={maxValue} basemap={basemap} setBasemap={chooseMap}
          primary={(daily && !area) || drawer || showRange || (showTram && showTramAccess) ? primary : undefined}
          comparisonId={drawer && tab === "compare" ? other?.locationId : undefined} radius={showRange ? radius : undefined}
          activeEvents={activeEvents} focusPoint={focusPoint} selectSite={openSite} synthetic={synthetic}
          tram={{ show: showTram, mode: tramMode, stops, network, feed: tramFeed, date: tramDate, hour,
            access: showTramAccess ? primaryStops : undefined, accessRadius: radius, focus: focusedStop }} /> :
          <section className="map-frame map-empty" aria-label="観測地点の地図">{locations?.result ? "観測地点はありません。" : "観測地点を取得中…"}</section>}
      </div>
      {daily && target ? <ForecastTimeline name={target.name} coverage={target.coverage?.[hour]}
        predictions={target.predictions} observations={target.observations} hour={hour} onHour={seek} />
      : <Timeline ageLabel={ageLabel} sites={sites} slots={slots} weather={weather?.result?.items} hour={hour} first={first} setHour={seek}
        tram={{ feed: tramFeed, network, stops, reference: tramReference, show: showTram }}
        setFirst={(value) => { setFirst(value); if (hour < value) seek(value); }} />}
      {drawer && primary && <Drawer tab={tab} chooseTab={setTab} close={() => setDrawer(false)} site={primary} other={other} sites={sites}
        attributes={dayMode === "date" && (tab !== "compare" || compareObserved) ? attributes : undefined} events={activeEvents} colored={!!crowd}
        chooseWindow={(start, end) => {
          playback.setMode(reducedMotion ? "paused" : "fixed");
          if (start < first) setFirst(0);
          seek(start);
          attributes.setDuration(end - start);
        }}
        choose={id => chooseSite(id, setPrimary)} chooseOther={id => chooseSite(id, setOther)} radius={radius} setRadius={setRadius} contexts={context?.result?.items}
        contextsAvailable={!context?.result?.notes.includes(unavailable)} primarySlot={currentSlot(primary)}
        otherSlot={other ? currentSlot(other) : { value: null, quality: "" }} samples={samples} hour={hour}
        rows={rows?.result} sources={sources} basemap={basemap}
        tram={{ primaryStops, otherStops, feed: tramFeed, focusStop }} />}
    </main>
  </Playback.Provider>;
}
