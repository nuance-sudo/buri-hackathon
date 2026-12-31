import type { WeatherHour } from "../../../../src/contracts/models.js";

export type WeatherEffect = "rain" | "snow" | "sleet" | "precipitation" | "sun" | "cloud" | "fog" | "neutral";
export interface CityWeather {
  effect: WeatherEffect;
  label: string;
  source: "観測" | "予報" | "なし";
  amount: number | null;
  depth: number | null;
  intensity: number;
}
type Reading = Pick<WeatherHour, "metricKey" | "value" | "rawValue" | "qualityFlag" | "isPrimarySource">;

export const noWeather: CityWeather = { effect: "neutral", label: "気象データなし", source: "なし",
  amount: null, depth: null, intensity: 0 };

function amount(value?: number | null) {
  return value != null && Number.isFinite(value) && value >= 0 ? value : null;
}

export function usableReadings<T extends Reading>(rows: readonly T[]) {
  return rows.filter(r => r.isPrimarySource && ["normal", "quasi_normal", "no_phenomenon"].includes(r.qualityFlag));
}

// Precipitation alone does not establish the phase. Snow on the ground is independent of snowfall.
export function cityWeather(rows: readonly Reading[], mode: "observed" | "forecast" | "average", forecast?: number | null): CityWeather {
  if (mode === "average") return { ...noWeather, label: "平均表示" };
  const readings = mode === "forecast" ? [] : usableReadings(rows);
  const get = (key: string) => readings.find(row => row.metricKey === key);
  const value = (key: string) => {
    const r = get(key);
    return r?.qualityFlag === "no_phenomenon" ? 0 : amount(r?.value);
  };
  const mm = mode === "forecast" ? amount(forecast) : value("precipitation_mm");
  const fall = value("snowfall_cm");
  const depth = value("snow_depth_cm");
  const text = get("weather_label")?.rawValue?.trim() ?? "";
  let effect: WeatherEffect = "neutral";
  let label = "";
  if (/みぞれ|霙/.test(text)) { effect = "sleet"; label = "みぞれ"; }
  else if (/雪/.test(text) || (fall ?? 0) > 0) { effect = "snow"; label = "雪"; }
  else if (/雨/.test(text)) { effect = "rain"; label = "雨"; }
  else if (mm !== null && mm > 0) { effect = "precipitation"; label = "降水"; }
  else if (/霧/.test(text)) { effect = "fog"; label = "霧"; }
  else if (/曇|くもり|雷/.test(text)) { effect = "cloud"; label = text; }
  else if (/晴/.test(text) || (value("sunshine_hours") ?? 0) > 0) { effect = "sun"; label = text || "日照あり"; }
  else if (mm === 0) label = "降水 0 mm";
  else if (!(depth && depth > 0)) return noWeather;
  if (depth && depth > 0) label += (label ? "・" : "") + "積雪 " + depth + " cm";
  const falling = ["snow", "rain", "sleet", "precipitation"].includes(effect);
  return { effect, label, source: mode === "forecast" ? "予報" : "観測", amount: mm, depth,
    intensity: falling ? Math.min(1, 0.24 + Math.sqrt(mm ?? fall ?? 0) * 0.2) : 0 };
}

export function drawWeather(ctx: CanvasRenderingContext2D, width: number, height: number, seconds: number, w: CityWeather) {
  if (!w.intensity) return;
  const count = Math.min(450, Math.ceil((width * height / 1700 + 45) * w.intensity));
  ctx.save();
  ctx.lineWidth = 1.15;
  ctx.strokeStyle = "rgba(176,220,255,0.56)";
  ctx.fillStyle = w.effect === "precipitation" ? "rgba(164,219,255,0.74)" : "rgba(245,252,255,0.86)";
  ctx.beginPath();
  for (let i = 1; i <= count; i++) {
    const near = (i * 0.618034) % 1;
    const snow = w.effect === "snow" || (w.effect === "sleet" && i % 2 === 0);
    const speed = (snow ? 34 : 285) * (1 + near);
    const y = ((i * 137.3 + seconds * speed) % (height + 24)) - 12;
    const drift = snow ? Math.sin(seconds * 1.1 + i) * 12 : -y * 0.18;
    const x = ((i * 243.51 + drift) % (width + 12) + width + 12) % (width + 12) - 6;
    if (snow || w.effect === "precipitation") {
      const radius = snow ? 1 + near * 1.65 : 1.4;
      ctx.moveTo(x + radius, y);
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
    } else {
      ctx.moveTo(x, y);
      ctx.lineTo(x - 1 - near, y + 6 + near * 6);
    }
  }
  if (w.effect !== "rain") ctx.fill();
  if (w.effect === "rain" || w.effect === "sleet") ctx.stroke();
  ctx.restore();
}
