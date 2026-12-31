import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import iconv from "iconv-lite";
import { expect, it, vi } from "vitest";
import { form, prepareWeather, weekly } from "../src/api/daily-weather.js";
import { noonWeather, predictedSky } from "../apps/web/src/calendar-weather.js";
import type { WeatherHour } from "../src/contracts/models.js";

function csv(day: string) {
  const header = ["気温", "降水量", "日照時間", "降雪", "積雪", "天気"];
  const start = Date.parse(day);
  return iconv.encode(
    [
      "ダウンロードした時刻：2026/1/3 8:40:00",
      "," + "富山,".repeat(11) + "富山",
      "年月日時," + header.flatMap((k) => [k, k]).join(","),
      "," + header.map(() => ",品質情報").join(","),
      ...Array.from(
        { length: 24 },
        (_, i) =>
          new Date(start + (i + 1) * 3600000).toISOString().slice(0, 19).replace("T", " ") +
          ",2,8,1,8,0,8,0,8,0,8,10,8",
      ),
    ].join("\r\n"),
    "cp932",
  );
}

it("retains observations and previous forecast on errors and fetches the gap on recovery", async () => {
  const root = mkdtempSync(join(tmpdir(), "weather-test-"));
  const seed = zipSync({ "weather/2025-12-31_2025-12-31.csv": csv("2025-12-31") });
  const current = zipSync({ "weather/week.json": Buffer.from('{"hours":[]}') });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const first = await prepareWeather(
      root,
      current,
      "2026-01-02",
      seed,
      async () => new Response(Buffer.from(csv("2026-01-01"))),
    );
    expect(first.rows).toHaveLength(144);
    expect(first.rows.find((row) => row.metric_key === "weather_label" && row.hour_jst === 0)?.raw_value).toBe("雨");
    const failed = await prepareWeather(
      root,
      zipSync(first.files),
      "2026-01-03",
      seed,
      async () => new Response("invalid"),
    );
    expect(failed.rows).toEqual(first.rows);
    expect(failed.files).toEqual(first.files);
    const next = await prepareWeather(root, zipSync(failed.files), "2026-01-03", seed, async (_, init) => {
      if (init?.method !== "POST") throw Error("offline");
      expect(String(init.body)).toEqual(String(form("2026-01-02", "2026-01-02")));
      return new Response(Buffer.from(csv("2026-01-02")));
    });
    expect(next.rows).toHaveLength(288);
    expect(next.end).toBe("2026-01-02");
  } finally {
    warn.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

it("aligns seven JST days across New Year and rejects shifted data", () => {
  const values = Array(169).fill(0);
  const time = values.map((_, i) => new Date(Date.UTC(2026, 11, 31, i)).toISOString().slice(0, 16));
  const raw = JSON.stringify({
    latitude: 36.7,
    longitude: 137.21,
    utc_offset_seconds: 32400,
    hourly_units: { temperature_2m: "°C", weather_code: "wmo code", precipitation: "mm", sunshine_duration: "s" },
    hourly: {
      time,
      temperature_2m: values,
      precipitation: values.map((_, i) => i),
      weather_code: values,
      sunshine_duration: values,
    },
  });
  const hours = weekly(raw, "2026-12-31");
  expect(hours).toHaveLength(168);
  expect(hours.at(-1)).toMatchObject({ time: "2027-01-06T23:00", rain: 168 });
  expect(() => weekly(raw, "2027-01-01")).toThrow();
  expect(predictedSky({ ...hours[12], code: 73 }, "2026-12-31")?.icon).toBe("予❄");
});

it("shows the closest valid weather with the actual observation hour", () => {
  const day = [9, 16].map(
    (hourJst) =>
      ({
        hourJst,
        metricKey: "weather_label",
        rawValue: "曇",
        qualityFlag: "normal",
        isPrimarySource: true,
      }) as WeatherHour,
  );
  expect(noonWeather(day)?.title).toContain("9時の観測");
});
