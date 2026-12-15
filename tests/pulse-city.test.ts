import { describe, expect, it } from "vitest";
import { cityAsset } from "../apps/web/city-model.mjs";
import { initialBasemap, mapStyle } from "../apps/web/src/pulse/basemaps.js";

describe("PULSE city background", () => {
  it("keeps the city data out of other styles and supports a proxied asset URL", () => {
    const center: [number, number] = [137.213, 36.695];
    const asset = "https://example.org/proxy/4174/assets/toyama-city-test.json";
    expect(initialBasemap("city-3d", "gsi-photo", false)).toBe("city-3d");
    const city = mapStyle("city-3d", center, true, asset);
    expect(city.sources).toEqual({ city: expect.objectContaining({ type: "geojson", data: asset }) });
    expect(city.layers.map(layer => layer.id)).toEqual(["background", "city-roads", "city-buildings"]);
    expect(city.layers[2]).toMatchObject({ type: "fill-extrusion", paint: { "fill-extrusion-height": ["get", "h"] } });
    for (const mode of ["offline-grid", "gsi-photo", "gsi-pale", "gsi-pmtiles-dark"] as const) {
      expect(JSON.stringify(mapStyle(mode, center, true, asset))).not.toContain(asset);
    }
  });

  it("ships the complete display geometry without survey records or raw heights", () => {
    const { fileName, source } = cityAsset();
    expect(fileName).toMatch(/^assets\/toyama-city-[0-9a-f]{12}\.json$/);
    const { features } = JSON.parse(source);
    let buildings = 0, roads = 0;
    for (const { geometry, properties } of features) {
      if (geometry.type === "Polygon") {
        buildings++;
        if (!(properties.h > 0 && properties.h <= 32)) throw new Error("Invalid display height");
      } else if (typeof properties.major === "boolean") roads++;
    }
    expect([buildings, roads]).toEqual([6363, 1825]);
    expect(source).not.toMatch(/building_id|height_m|survey_status/);
  });
});
