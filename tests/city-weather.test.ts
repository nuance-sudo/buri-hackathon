import { describe, expect, it } from "vitest";
import { cityWeather, noWeather } from "../apps/web/src/pulse/weather.js";
import { cityLighting, weatherLighting } from "../apps/web/src/pulse/lighting.js";

function metric(metricKey: string, value: number | null, rawValue: string | null = null) {
  return { metricKey, value, rawValue, qualityFlag: "normal" as const, isPrimarySource: true };
}
const label = (value: string) => metric("weather_label", null, value);
const rain = (value: number) => metric("precipitation_mm", value);

describe("weather on the city map", () => {
  it("keeps unknown, invalid, auxiliary and averaged weather neutral", () => {
    expect(cityWeather([], "observed")).toEqual(noWeather);
    expect(cityWeather([{...rain(10),qualityFlag:"suspect"}, {...label("雪"),isPrimarySource:false},
      {...label("雨"),qualityFlag:"missing"},rain(-1)], "observed")).toEqual(noWeather);
    expect(cityWeather([label("雨")], "average", 20).intensity).toBe(0);
    expect(weatherLighting(12, noWeather)).toEqual(cityLighting(12));
  });
  it("distinguishes forecast precipitation from observed snow and clear skies", () => {
    expect(cityWeather([label("雪")], "forecast", 2)).toMatchObject({effect:"precipitation",source:"予報",depth:null});
    expect(cityWeather([label("雨")], "forecast", null)).toEqual(noWeather);
    expect(cityWeather([], "forecast", 0)).toMatchObject({effect:"neutral",intensity:0,amount:0});
    expect(cityWeather([rain(1)], "observed").effect).toBe("precipitation");
    expect(cityWeather([label("雪"),rain(0)], "observed", 10).effect).toBe("snow");
    expect(cityWeather([label("みぞれ"),rain(2)], "observed").effect).toBe("sleet");
  });
  it("uses bounded intensities, including trace rain", () => {
    const levels = [0,1,10,1000].map(mm => cityWeather([label("雨"),rain(mm)], "observed").intensity);
    expect(levels[0]).toBeGreaterThan(0);
    expect(levels[1]).toBeGreaterThan(levels[0]);
    expect(levels[2]).toBeGreaterThan(levels[1]);
    expect(levels[3]).toBe(1);
  });
  it("separates hourly snowfall from standing snow", () => {
    const flakes = cityWeather([metric("snowfall_cm", 2)], "observed");
    expect(flakes.effect).toBe("snow");
    expect(weatherLighting(11, flakes).park).toBe(cityLighting(11).park);
    const cover = cityWeather([metric("snow_depth_cm", 12),label("曇")], "observed");
    expect(cover.intensity).toBe(0);
    expect(weatherLighting(11, cover).park).not.toBe(cityLighting(11).park);
    expect(weatherLighting(11, cover).water).toBe(cityLighting(11).water);
  });
  it("brightens daylight only and preserves nighttime lamps", () => {
    const sun = cityWeather([metric("sunshine_hours", 0.9)], "observed");
    expect(weatherLighting(12, sun).strength).toBeGreaterThan(cityLighting(12).strength);
    expect(weatherLighting(23, sun)).toEqual(cityLighting(23));
    expect(weatherLighting(21, cityWeather([label("雨")], "observed")).lamps).toBe(true);
  });
});
