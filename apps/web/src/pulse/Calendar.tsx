import { useEffect, useMemo, useState } from "react";
import type { Event, EventSession, Location, PedestrianDateSummary } from "../../../../src/contracts/models.js";
import type { ForecastDay } from "../../../../src/contracts/forecast.js";
import { noonWeather, useCalendarWeather } from "../calendar-weather.js";
import { editions } from "../event-history.js";
import { compactDayTotal, fmt, shortEventLabel } from "./analysis.js";
import "./calendar.css";

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"] as const;

export type DayEventEntry = {
  event: Event;
  session: EventSession;
  venue?: Location;
};

interface Props {
  forecasts?: readonly ForecastDay[];
  version?: string;
  days: readonly PedestrianDateSummary[];
  events: readonly Event[];
  venues: readonly Location[];
  today: string;
  forecastDates: readonly string[];
  backtestDates?: readonly string[];
  selectedDate: string;
  baselineDate: string;
  onSelect: (date: string) => void;
  onBrowseMonth: (month: string) => void;
  onFocusVenue?: (venue: Location) => void;
}

function formatSessionWindow(session: EventSession): string {
  const start = session.startTimeJst?.slice(0, 5);
  const end = session.endTimeJst?.slice(0, 5);
  if (start && end) return `${start}–${end} JST`;
  if (start) return `${start}〜 JST`;
  return "終日 / 時刻枠未記載";
}

export function Calendar({ forecasts, version, days, events, venues, today, forecastDates, backtestDates = [], selectedDate, baselineDate, onSelect, onBrowseMonth, onFocusVenue }: Props) {
  const byDate = useMemo(() => new Map(days.map((day) => [day.observedDateJst, day])), [days]);
  const forecastByDate = useMemo(() => new Set(forecastDates), [forecastDates]);
  const venueById = useMemo(() => new Map(venues.map((venue) => [venue.locationId, venue])), [venues]);
  const eventsByDate = useMemo(() => {
    const map = new Map<string, DayEventEntry[]>();
    for (const event of events) {
      const venue = venueById.get(event.venueLocationId);
      for (const session of event.sessions) {
        const list = map.get(session.dateJst) ?? [];
        list.push({ event, session, venue });
        map.set(session.dateJst, list);
      }
    }
    return map;
  }, [events, venueById]);

  const months = useMemo(() => {
    const lastWeatherDay = new Date(Date.parse(today)+6*86400000);
    const week = Number.isFinite(lastWeatherDay.getTime()) ? [lastWeatherDay.toISOString().slice(0,10)] : [];
    const dates = [...week, ...byDate.keys(), ...eventsByDate.keys(), ...editions.flatMap(e=>e.dates), ...forecastByDate, today, selectedDate, baselineDate];
    return [...new Set(dates.filter(Boolean).map((date) => date.slice(0, 7)))].sort();
  }, [byDate, eventsByDate, forecastByDate, today, selectedDate, baselineDate]);
  const selectedMonth = (selectedDate || today).slice(0, 7);
  const [displayedMonth, setMonth] = useState(selectedMonth);

  useEffect(() => {
    setMonth(selectedMonth);
  }, [selectedMonth]);

  const month = months.includes(displayedMonth) ? displayedMonth : selectedMonth;
  const weather = useCalendarWeather(month,version);
  function sky(date:string) {
    const rain = !backtestDates.includes(date) && date>=today ? forecasts?.find(f=>f.day===date)?.rain?.[12] : undefined;
    return noonWeather(weather.days.get(date) ?? []) ?? (date>=today ? weather.forecast.get(date) : undefined)
      ?? noonWeather([],rain);
  }
  const extra = (date:string)=>editions.filter(e=>e.dates.includes(date) &&
    !eventsByDate.get(date)?.some(row=>row.event.eventName===e.name));
  const browse = (next: string) => {
    setMonth(next);
    onBrowseMonth(next);
  };
  const monthIndex = months.indexOf(month);
  const [yearNum, monthNum] = month.split("-").map(Number);
  const firstWeekday = new Date(Date.UTC(yearNum, monthNum - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(yearNum, monthNum, 0)).getUTCDate();
  const totalCells = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
  const selectedEvents = eventsByDate.get(selectedDate) ?? [];

  return (
    <div className="calendar-picker">
      <div className="calendar-nav">
        <button
          type="button"
          className="cal-step"
          aria-label="前の月"
          disabled={monthIndex <= 0}
          onClick={() => monthIndex > 0 && browse(months[monthIndex - 1])}
        >
          ‹
        </button>
        <select
          className="cal-month-select"
          aria-label="表示する月"
          value={month}
          onChange={(event) => browse(event.target.value)}
        >
          {months.map((item) => {
            const [y, m] = item.split("-");
            return <option key={item} value={item}>{y}年 {Number(m)}月</option>;
          })}
        </select>
        <button
          type="button"
          className="cal-step"
          aria-label="次の月"
          disabled={monthIndex < 0 || monthIndex >= months.length - 1}
          onClick={() => monthIndex >= 0 && monthIndex < months.length - 1 && browse(months[monthIndex + 1])}
        >
          ›
        </button>
        <button
          type="button"
          className="cal-today"
          onClick={() => {
            setMonth(today.slice(0, 7));
            onSelect(today);
          }}
        >
          今日
        </button>
      </div>
      <div className="calendar-grid" role="group" aria-label={`${yearNum}年${monthNum}月の日付`}>
        {WEEKDAYS.map((weekday, idx) => (
          <span key={weekday} className="calendar-weekday" data-weekend={idx === 0 || idx === 6 ? "" : undefined}>
            {weekday}
          </span>
        ))}
        {Array.from({ length: totalCells }, (_, idx) => {
          const day = idx + 1 - firstWeekday;
          if (day < 1 || day > daysInMonth) return <span key={`pad-${idx}`} />;
          const key = `${month}-${String(day).padStart(2, "0")}`;
          const entry = byDate.get(key);
          const dayEvents = eventsByDate.get(key) ?? [];
          const names = [...dayEvents.map(e=>e.event.eventName),...extra(key).map(e=>e.name)];
          const reading = sky(key);
          const isToday = key === today;
          const isSelected = key === selectedDate;
          const isBaseline = key === baselineDate;
          const hasForecast = forecastByDate.has(key);
          const backtest = backtestDates.includes(key);
          if (!entry && !isToday && !isSelected && !isBaseline && !hasForecast && !names.length) {
            return (
              <span key={key} className="calendar-date calendar-empty">
                <span className="day-number" title={reading?.title}>{day} {reading?.icon}</span>
                <span className="day-event" />
                <span className="day-total" />
              </span>
            );
          }
          const observationPending = !entry && (isToday || hasForecast);
          const weekday = idx % 7;
          const isWeekend = entry?.isWeekend ?? (weekday === 0 || weekday === 6);
          const observationLabel = entry
            ? entry.totalPassingCount === null ? "全地点欠測" : `延べ ${fmt(entry.totalPassingCount)} 通過`
            : observationPending ? "観測未着" : "観測なし";
          const label = [
            `${key}（${entry?.dayOfWeekJa ?? WEEKDAYS[weekday]}${entry?.isNationalHoliday ? "・祝" : ""}）`,
            isToday ? "今日" : "",
            ...names, reading?.title,
            isBaseline ? "比較基準日" : "",
            observationLabel,
            backtest ? "過去検証あり" : hasForecast ? "予測あり" : "",
          ].filter(Boolean).join(" · ");
          return (
            <button
              key={key}
              type="button"
              className="calendar-date"
              data-date={key}
              data-event={names.length ? "" : undefined}
              data-baseline={isBaseline ? "" : undefined}
              data-weekend={isWeekend || entry?.isNationalHoliday ? "" : undefined}
              data-holiday={entry?.isNationalHoliday ? "" : undefined}
              data-missing={entry?.totalPassingCount === null ? "" : undefined}
              data-forecast={hasForecast ? "" : undefined}
              data-backtest={backtest ? "" : undefined}
              aria-current={isToday ? "date" : undefined}
              aria-pressed={isSelected}
              aria-label={label}
              title={label}
              onClick={() => onSelect(key)}
            >
              <span className="day-number">
                {day} {reading?.icon}
                {entry?.isNationalHoliday && <i>祝</i>}
              </span>
              <span className="day-event">
                {names.length > 0 && (
                  <>
                    <span className="day-event-name">{shortEventLabel(names[0])}</span>
                    {names.length > 1 && <span className="day-event-more">+{names.length - 1}</span>}
                  </>
                )}
              </span>
              <span className="day-total">
                {entry ? compactDayTotal(entry.totalPassingCount) : observationPending ? "未着" : ""}
              </span>
            </button>
          );
        })}
      </div>
      <p className="calendar-key">
        <span><b className="evt-key">催事</b> イベント日</span>
        <span><b className="sel-key">■</b> 選択日</span>
        {baselineDate && <span><b className="base-key">┄</b> 基準日</span>}
        {forecastDates.length > backtestDates.length && <span><i className="forecast-key" aria-hidden="true" /> 予測あり</span>}
        {backtestDates.length > 0 && <span><i className="forecast-key backtest-key" aria-hidden="true" /> 過去検証</span>}
      </p>
      <p className="calendar-key">{weather.error ? "天気を取得できません" : "原則12時の観測 · 予は予報"}　{selectedDate.startsWith(month) && sky(selectedDate)?.title}</p>
      {extra(selectedDate).map(e=><div className="event-card" key={e.name}>{e.name}（公表日程）</div>)}
      {selectedEvents.length > 0 && (
        <div className="event-summary" aria-label="選択日のイベント">
          {selectedEvents.map(({ event, session, venue }) => (
            <div key={`${event.eventId}-${session.dateJst}`} className="event-card">
              <div className="event-name">{event.eventName}</div>
              <div className="event-meta">
                <span>{formatSessionWindow(session)}</span>
                {venue && <span>開催地: <b>{venue.displayName}</b></span>}
              </div>
              {venue && onFocusVenue && (
                <button type="button" className="event-focus-btn" onClick={() => onFocusVenue(venue)}>
                  開催地を地図で見る
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
