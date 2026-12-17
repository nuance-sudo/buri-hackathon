import { describe, expect, it } from "vitest";
import { apiUrl } from "../apps/web/src/api/url.js";
import {
  averageSlots, compactDayTotal, compareLocations, diffColor, difference, observationState, rateLabel, shortEventLabel,
  slotAt, sourceLines, volumeColor, waveform,
} from "../apps/web/src/pulse/analysis.js";
import { initialBasemap, mapStyle } from "../apps/web/src/pulse/basemaps.js";
import { areaCamera, mapCamera, meshRing } from "../apps/web/src/pulse/geometry.js";
import type { PedestrianProfile, Provenance } from "../src/contracts/models.js";

describe("PULSE presentation", () => {
  it("centers the station cluster independently of other areas", () => {
    const sites = [
      { areaId: "2", longitude: 14, latitude: -25 },
      { areaId: "1", longitude: 10, latitude: -23 },
      { areaId: "1", longitude: 11, latitude: -22 },
      { areaId: "1", longitude: 15, latitude: -21 },
    ];
    expect(areaCamera(sites, "1")?.center).toEqual([12, -22]);
    expect(areaCamera(sites, "2")?.center).toEqual([14, -25]);
    expect(areaCamera(sites, "missing")).toBeUndefined();
  });

  it("preserves the SageMaker proxy prefix unless an explicit origin is supplied", () => {
    const relative = apiUrl("/locations", { areaId: "a/b c", use: false, omit: undefined });
    expect(relative).toBe("./locations?areaId=a%2Fb+c&use=false");
    expect(new URL(relative, "https://studio.example/jupyterlab/default/proxy/4174/").pathname)
      .toBe("/jupyterlab/default/proxy/4174/locations");
    expect(apiUrl("mesh-profiles", {}, "https://api.example/stage/")).toBe("https://api.example/stage/mesh-profiles");
  });

  it("resolves the basemap by query, configuration and source, with an offline style", () => {
    expect(initialBasemap("gsi-pale", "gsi-photo", true)).toBe("gsi-pale");
    expect(initialBasemap("typo", "gsi-pmtiles-dark", true)).toBe("gsi-pmtiles-dark");
    expect(initialBasemap(null, "auto", true)).toBe("offline-grid");
    expect(initialBasemap(null, undefined, false)).toBe("city-3d");
    expect(initialBasemap(null, "auto", false)).toBe("city-3d");
    expect(initialBasemap(null, "gsi-photo", false)).toBe("gsi-photo");
    expect(initialBasemap("gsi-photo", "city-3d", false)).toBe("gsi-photo");
    expect(initialBasemap(null, undefined, true)).toBe("offline-grid");
    expect(JSON.stringify(mapStyle("offline-grid", [12.34, -23.45], true))).not.toMatch(/https?:|pmtiles:|glyphs/);
    expect(mapStyle("gsi-pmtiles-dark", [137.21, 36.69], true).layers).toContainEqual(expect.objectContaining({
      type: "fill-extrusion", "source-layer": "BldA", paint: expect.objectContaining({ "fill-extrusion-height": 10 }),
    }));
  });

  it("derives a camera for arbitrary fixture coordinates and computes the JIS quarter-mesh dimensions", () => {
    expect(mapCamera([{ longitude: 12, latitude: -24 }, { longitude: 14, latitude: -22 }]))
      .toEqual({ center: [13, -23], bounds: [[12, -24], [14, -22]] });
    const mesh = meshRing(137.213, 36.698);
    expect(mesh[0]).toEqual(mesh[4]);
    expect(mesh[1][0] - mesh[0][0]).toBeCloseTo(0.003125, 9);
    expect(mesh[2][1] - mesh[1][1]).toBeCloseTo(0.00208333333, 9);
  });

  it("preserves true zero, draws gaps, and weights day-of-week profiles by valid samples", () => {
    expect([0, null, 15].map(observationState)).toEqual(["zero", "missing", "positive"]);
    expect(waveform([0, 4, null, 9, 0], (index) => index, (value) => value)).toBe("M0,0 L1,4 M3,9 L4,0");
    const row: PedestrianProfile = { locationId: "C", dataClassification: "synthetic_fixture", calendarDayType: "weekday",
      dayOfWeekIso: 1, hourJst: 5, isCoreObservationHour: true, averagePassingCount: 0, totalPassingCount: 0,
      validSampleCount: 1, missingSampleCount: 2, zeroSampleCount: 1 };
    const slots = averageSlots([row, { ...row, dayOfWeekIso: 2, averagePassingCount: 4, totalPassingCount: 12, validSampleCount: 3 },
      { ...row, calendarDayType: "weekend_holiday", totalPassingCount: 200 }], "weekday");
    expect(slotAt(slots, row, 5)).toEqual({ value: 3, quality: "有効 4 件 / 欠測 4 件" });
  });

  it("distinguishes an undefined rate from a missing comparison and retains signed metrics", () => {
    expect(difference(15, 0)).toEqual({ delta: 15, rate: null });
    expect(rateLabel(difference(15, 0))).toBe("未定義");
    expect(rateLabel(difference(null, 0))).toBe("算出不可");
    const comparison = compareLocations({ value: 15, quality: "ok" }, { value: 30, quality: "ok" });
    expect(comparison.flow).toEqual({ delta: -15, rate: -0.5 });
    expect(comparison.metrics[0]).toMatchObject({ a: null, b: null, widthA: 0, widthB: 0 });
  });

  it("deduplicates identical source title and attribution", () => {
    const source = { sourceName: " Example ", attributionText: "Example" } as Provenance;
    expect(sourceLines(source)).toEqual(["Example"]);
    expect(sourceLines({ ...source, attributionText: "Processed for display" })).toEqual(["Example", "Processed for display"]);
  });

  it("maps intensity colors, diff colors, and compact calendar totals matching the prototype", () => {
    expect(volumeColor(null, 2000)).toBe("#9da6ad");
    expect(volumeColor(0, 2000)).toBe("#4c81f2");
    expect(volumeColor(2000, 2000)).toBe("#ff5459");
    expect(diffColor(null, null)).toBe("#9da6ad");
    expect(diffColor(10, null)).toBe("#ff9b52");
    expect(diffColor(0, 0)).toBe("#e6e9ed");
    expect(compactDayTotal(null)).toBe("欠測");
    expect(compactDayTotal(45)).toBe("45");
    expect(compactDayTotal(124600)).toBe("12.5万");
    expect(shortEventLabel("第72回全日本チンドンコンクール")).toBe("チンドン");
    expect(shortEventLabel("超絶！ザ・スゴ技ショー VOL80")).toBe("スゴ技シ");
  });
});
