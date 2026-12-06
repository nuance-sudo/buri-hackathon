import { expect, it } from "vitest";
import { readJson } from "../src/adapters/storage.js";
import { CoordinatePrecision } from "../src/contracts/enums.js";

interface Camera {
  location_id: string;
  camera_count: number;
  db_name: string;
  cam_js_name: string;
  crs: string;
  data_classification: string;
  area_id: string;
  longitude: number;
  latitude: number;
  coordinatePrecision: CoordinatePrecision;
  coordinateSourceUrl: string;
  coordinateSourceFetchedAt: string;
  coordinateBasisNote: string;
  supportingSourceIds: string[];
  dp_x: number;
  dp_y: number;
  supports_attributes: boolean;
  schema_variant: string;
  direction_breakdown_type: string;
}

interface Calibration {
  controlResidualMaxMeters: number;
  affineCoefficients: [number, number][];
}

const master = readJson<{
  cameras: Camera[];
  crs: string;
  calibration: { north: Calibration; south: Calibration };
  sources: Record<string, unknown>;
  mapPixelsPerDrawingUnit: number;
  validationReferences: {
    cameraId: string; source: string; longitude: number; latitude: number; distanceMeters: number;
  }[];
}>("data/reference/toyama_ai_camera_locations.json");

function distance(first: { longitude: number; latitude: number }, second: { longitude: number; latitude: number }) {
  const rad = Math.PI / 180;
  const [lon1, lat1, lon2, lat2] = [first.longitude, first.latitude, second.longitude, second.latitude].map((deg) => deg * rad);
  const halfChord = Math.sin((lat2 - lat1) / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin((lon2 - lon1) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(halfChord));
}

function inside(value: number, low: number, high: number) {
  expect(value).toBeGreaterThan(low);
  expect(value).toBeLessThan(high);
}

it("audits 27 calibrated WGS84 camera locations and 52 devices", () => {
  const { cameras } = master;
  expect(cameras.map((row) => row.location_id)).toEqual(
    Array.from({ length: 27 }, (_, index) => String(index + 1).padStart(2, "0")),
  );
  expect(master.crs).toBe("EPSG:4326");
  expect(cameras.reduce((count, row) => count + row.camera_count, 0)).toBe(52);
  expect(new Set(cameras.map((row) => `${row.longitude},${row.latitude}`)).size).toBe(27);
  expect(cameras.filter((row) => row.db_name !== row.cam_js_name)).toHaveLength(6);
  for (const row of cameras) {
    const fit = master.calibration[row.area_id === "1" ? "north" : "south"];
    expect(fit.controlResidualMaxMeters).toBeLessThan(10);
    expect(row).toMatchObject({ crs: "EPSG:4326", data_classification: "estimated" });
    inside(row.longitude, 137.209, 137.221);
    inside(row.latitude, 36.687, 36.708);
    expect(Object.values(CoordinatePrecision)).toContain(row.coordinatePrecision);
    expect(row.coordinatePrecision).not.toBe(CoordinatePrecision.SYNTHETIC_REFERENCE);
    expect(new URL(row.coordinateSourceUrl).protocol).toBe("https:");
    expect(row.coordinateSourceFetchedAt).toMatch(/\+09:00$/);
    expect(Number.isFinite(Date.parse(row.coordinateSourceFetchedAt))).toBe(true);
    expect(row.coordinateBasisNote).toBeTruthy();
    expect(row.supportingSourceIds.every((source) => Object.hasOwn(master.sources, source))).toBe(true);
    expect(row.supportingSourceIds).toEqual(expect.arrayContaining(["cam.js", "official.webp"]));
    expect(Number.isInteger(row.dp_x) && Number.isInteger(row.dp_y)).toBe(true);
    expect(row.dp_x).toBeGreaterThanOrEqual(250);
    expect(row.dp_x).toBeLessThanOrEqual(650);
    expect(row.dp_y).toBeGreaterThanOrEqual(350);
    expect(row.dp_y).toBeLessThanOrEqual(1500);
    const units = [row.dp_x * master.mapPixelsPerDrawingUnit, row.dp_y * master.mapPixelsPerDrawingUnit, 1];
    for (const [index, coordinate] of [row.longitude, row.latitude].entries()) {
      const restored = units.reduce((sum, value, coefficient) => sum + value * fit.affineCoefficients[coefficient][index], 0);
      expect(Math.abs(restored - coordinate)).toBeLessThanOrEqual(5.1e-7);
    }
  }
  expect(cameras.filter((row) => !row.supports_attributes).map((row) => row.location_id)).toEqual(["06", "07"]);
  expect(cameras[6]).toMatchObject({ schema_variant: "station_4way_10", direction_breakdown_type: "cardinal_4way" });
  expect(cameras[7]).toMatchObject({ schema_variant: "underpass_6part_22", direction_breakdown_type: "underpass_6part" });
});

it("checks relative geography and Haversine distances to stops, venues and landmarks", () => {
  const { cameras } = master;
  const north = cameras.slice(0, 13);
  const south = cameras.slice(13);
  expect(new Set(north.map((row) => row.area_id))).toEqual(new Set(["1"]));
  expect(new Set(south.map((row) => row.area_id))).toEqual(new Set(["2"]));
  expect(Math.min(...north.map((row) => row.latitude)) - Math.max(...south.map((row) => row.latitude))).toBeGreaterThan(0.009);
  expect(cameras[6].latitude).toBeGreaterThan(cameras[5].latitude);
  const street = cameras.slice(13, 22).sort((a, b) => a.dp_x - b.dp_x).map((row) => row.longitude);
  expect(street).toEqual([...street].sort((a, b) => a - b));

  const ranges = new Map<string, [number, number]>([
    ["07/GTFS stop 3001-C15_01", [15, 90]], ["07/EVT_20250323_WEEKEND", [30, 130]],
    ["17/GTFS stop 3002-C25_01", [45, 150]], ["17/EVT_20260613_SKILL_SHOW", [100, 225]],
    ["17/OSM way 220014128", [40, 120]], ["14/GTFS stop 3002-C24_01", [45, 150]],
    ["14/EVT_20260926_TOYAMA_FESTIVAL", [120, 270]], ["14/gsi-7.json", [0, 60]],
  ]);
  const seen = new Set<string>();
  for (const point of master.validationReferences) {
    const key = point.cameraId + "/" + point.source;
    const range = ranges.get(key);
    expect(range).toBeDefined();
    if (!range) throw new Error(`Unexpected validation reference: ${key}`);
    const actual = distance(cameras[Number(point.cameraId) - 1], point);
    inside(actual, ...range);
    expect(Math.abs(actual - point.distanceMeters)).toBeLessThanOrEqual(0.051);
    seen.add(key);
  }
  expect(seen).toEqual(new Set(ranges.keys()));
});
