import { cityLighting, updateLighting } from "../apps/web/src/pulse/lighting.js";
import { vi } from "vitest";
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
    expect(city.layers.map(layer => layer.id)).toEqual(["background", "city-parks", "city-water", "city-channels", "city-roads", "city-buildings"]);
    expect(city.layers.at(-1)).toMatchObject({ type: "fill-extrusion", paint: { "fill-extrusion-height": ["get", "h"] } });
    for (const mode of ["offline-grid", "gsi-photo", "gsi-pale", "gsi-pmtiles-dark"] as const) {
      expect(JSON.stringify(mapStyle(mode, center, true, asset))).not.toContain(asset);
    }
  });

  it("ships the complete display geometry without survey records or raw heights", () => {
    const { fileName, source } = cityAsset();
    expect(fileName).toMatch(/^assets\/toyama-city-[0-9a-f]{12}\.json$/);
    const { features } = JSON.parse(source);
    let buildings = 0, roads = 0;
    const landscape: Record<string, number> = {};
    for (const { geometry, properties } of features) {
      if (properties.kind) {
        landscape[properties.kind] = (landscape[properties.kind] ?? 0) + 1;
        expect(geometry.type).toBe(properties.kind === "channel" ? "LineString" : "Polygon");
      } else if (geometry.type === "Polygon") {
        buildings++;
        if (!(properties.h > 0 && properties.h <= 32)) throw new Error("Invalid display height");
      } else if (typeof properties.major === "boolean") roads++;
    }
    expect(landscape).toEqual({park: 16, water: 37, channel: 17});
    expect([buildings, roads]).toEqual([6363, 1825]);
    expect(source).not.toMatch(/building_id|height_m|survey_status/);
  });
});

describe("city lighting in JST", () => {
  it("selects all 24 hours without gaps or overlaps", () => {
    const phases = Array.from({length: 24}, (_, hour) => cityLighting(hour).label);
    expect(phases.join("")).toBe("夜".repeat(5) + "朝".repeat(5) + "昼".repeat(6) + "夕方".repeat(3) + "夜".repeat(5));
    expect([8, 12, 17, 22].map(h => cityLighting(h).lamps)).toEqual([false, false, true, true]);
  });

  it("updates lighting and base colors without changing data, camera or flow overlays", () => {
    const map = {setLight: vi.fn(), setPaintProperty: vi.fn()};
    for (const hour of [5, 10, 16, 19]) {
      const style = mapStyle("city-3d", [137.21, 36.69], true, "city.json", hour);
      updateLighting(map, cityLighting(hour));
      expect(map.setLight).toHaveBeenLastCalledWith(style.light);
      for (const layer of style.layers) {
        for (const [name, value] of Object.entries(layer.paint ?? {})) {
          if (name.endsWith("-color")) expect(map.setPaintProperty).toHaveBeenCalledWith(layer.id, name, value);
        }
      }
    }
    expect(map.setPaintProperty).toHaveBeenCalledTimes(28);
    expect(mapStyle("gsi-photo", [137, 36], true, "", 6)).toEqual(mapStyle("gsi-photo", [137, 36], true, "", 22));
  });
});
