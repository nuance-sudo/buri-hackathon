import { useMemo } from "react";
import type { AnalyticsResult, WeatherHour, SkyHour } from "../../../src/contracts/models.js";
import { useApi } from "./api/client.js";
import { cityWeather, usableReadings } from "./pulse/weather.js";

export function noonWeather(rows: readonly WeatherHour[], rain?: number | null) {
  const noon = usableReadings(rows.filter((row) => row.hourJst === 12));
  const nearby = usableReadings(rows)
    .filter((r) => r.metricKey === "weather_label" && r.rawValue)
    .sort((a, b) => Math.abs(a.hourJst - 12) - Math.abs(b.hourJst - 12) || a.hourJst - b.hourJst)[0];
  const hour = nearby?.hourJst ?? 12;
  const readings = hour === 12 ? noon : usableReadings(rows.filter((r) => r.hourJst === hour));
  const scene = cityWeather(readings, "observed");
  const temp = readings.find((row) => row.metricKey === "air_temperature_c")?.value;
  if (scene.source === "なし" && temp == null) {
    if (rain == null || rain < 0 || !Number.isFinite(rain)) return;
    return { icon: rain > 0 ? "予☂" : "予0", title: "12時の降水予報 " + rain + " mm" };
  }
  const icon = { sun: "☀", cloud: "☁", rain: "☂", snow: "❄", sleet: "❄", fog: "霧", precipitation: "☂", neutral: "−" }[
    scene.effect
  ];
  return {
    icon,
    title: hour + "時の観測 " + (scene.source === "なし" ? "" : scene.label) + (temp == null ? "" : " " + temp + "℃"),
  };
}

export function predictedSky(h: SkyHour, issued: string) {
  const code = h.code;
  const icon =
    code == null
      ? h.rain == null
        ? ""
        : h.rain > 0
          ? "☂"
          : "0"
      : code <= 1
        ? "☀"
        : code <= 3
          ? "☁"
          : code <= 48
            ? "霧"
            : code >= 95
              ? "雷"
              : (code >= 71 && code <= 77) || code === 85 || code === 86
                ? "❄"
                : "☂";
  if (!icon) return;
  return {
    icon: "予" + icon,
    title:
      "12時の予報 " +
      icon +
      (h.temperature == null ? "" : " " + h.temperature + "℃") +
      (h.rain == null ? "" : " 降水 " + h.rain + " mm") +
      "（Open-Meteo " +
      issued +
      "取得）",
  };
}

export function useCalendarWeather(month: string, version?: string) {
  const snapshot = useMemo(() => ({ version }), [version]);
  const [year, m] = month.split("-").map(Number);
  const dateTo = new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
  const result = useApi<AnalyticsResult<WeatherHour> & { weatherForecast?: { hours: SkyHour[]; issued: string } }>(
    "weather-hourly",
    { dateFrom: month + "-01", dateTo },
    true,
    snapshot,
  );
  return useMemo(() => {
    const days = new Map<string, WeatherHour[]>();
    for (const row of result?.result?.items ?? []) {
      const list = days.get(row.observedDateJst) ?? [];
      list.push(row);
      days.set(row.observedDateJst, list);
    }
    const forecast = new Map<string, ReturnType<typeof predictedSky>>();
    const week = result?.result?.weatherForecast;
    if (week)
      for (const hour of week.hours) {
        if (hour.time.endsWith("T12:00")) forecast.set(hour.time.slice(0, 10), predictedSky(hour, week.issued));
      }
    return { days, forecast, error: result?.error };
  }, [result]);
}
