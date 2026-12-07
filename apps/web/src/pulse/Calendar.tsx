import { useEffect, useMemo, useState } from "react";
import type { PedestrianDateSummary } from "../../../../src/contracts/models.js";
import { compactDayTotal, fmt } from "./analysis.js";

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"] as const;

interface Props {
  days: readonly PedestrianDateSummary[];
  selectedDate: string;
  baselineDate: string;
  onSelect: (date: string) => void;
}

export function Calendar({ days, selectedDate, baselineDate, onSelect }: Props) {
  const byDate = useMemo(() => new Map(days.map((day) => [day.observedDateJst, day])), [days]);
  const months = useMemo(() => [...new Set(days.map((day) => day.observedDateJst.slice(0, 7)))].sort(), [days]);
  const multiYear = useMemo(() => new Set(months.map((month) => month.slice(0, 4))).size > 1, [months]);
  const selectedMonth = selectedDate.slice(0, 7);
  const [month, setMonth] = useState(selectedMonth || months.at(-1) || "");

  useEffect(() => {
    if (selectedMonth && months.includes(selectedMonth)) setMonth(selectedMonth);
    else if (!months.includes(month) && months.length) setMonth(months.at(-1)!);
  }, [selectedMonth, months]);

  if (!month) return null;
  const [yearNum, monthNum] = month.split("-").map(Number);
  const firstWeekday = new Date(Date.UTC(yearNum, monthNum - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(yearNum, monthNum, 0)).getUTCDate();
  const totalCells = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;

  return (
    <div className="calendar-picker">
      <div className="calendar-months" role="group" aria-label="表示する月">
        {months.map((item) => {
          const [y, m] = item.split("-");
          const label = multiYear ? `${y}/${Number(m)}月` : `${Number(m)}月`;
          return (
            <button key={item} type="button" aria-pressed={item === month} onClick={() => setMonth(item)}>
              {label}
            </button>
          );
        })}
      </div>
      <div className="calendar-grid" role="group" aria-label={`${yearNum}年${monthNum}月の観測日`}>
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
          if (!entry) {
            return (
              <span key={key} className="calendar-date calendar-empty">
                <span className="day-number">{day}</span>
                <span className="day-total" />
              </span>
            );
          }
          const totalText = entry.totalPassingCount === null
            ? "全地点欠測"
            : `延べ ${fmt(entry.totalPassingCount)} 通過`;
          const label = [
            `${key}（${entry.dayOfWeekJa}${entry.isNationalHoliday ? "・祝" : ""}）`,
            key === baselineDate ? "比較基準日" : "",
            totalText,
          ].filter(Boolean).join(" · ");
          return (
            <button
              key={key}
              type="button"
              className="calendar-date"
              data-date={key}
              data-baseline={key === baselineDate ? "" : undefined}
              data-weekend={entry.isWeekend || entry.isNationalHoliday ? "" : undefined}
              data-holiday={entry.isNationalHoliday ? "" : undefined}
              data-missing={entry.totalPassingCount === null ? "" : undefined}
              aria-pressed={key === selectedDate}
              aria-label={label}
              title={label}
              onClick={() => onSelect(key)}
            >
              <span className="day-number">
                {day}
                {entry.isNationalHoliday && <i>祝</i>}
              </span>
              <span className="day-total">{compactDayTotal(entry.totalPassingCount)}</span>
            </button>
          );
        })}
      </div>
      <p className="calendar-key">
        <span><b className="sel-key">■</b> 選択日</span>
        <span><b className="base-key">┄</b> 比較基準日</span>
        <span>下段: 全地点日計</span>
      </p>
    </div>
  );
}
