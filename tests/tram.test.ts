import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DuckDBParquetAdapter } from "../src/adapters/duckdb-local.js";
import { buildFixture } from "../src/adapters/fixture-builder.js";
import { loadLocalExtensions } from "../src/adapters/local-extensions.js";
import { LocationType } from "../src/contracts/enums.js";
import { validateTramNetwork } from "../src/contracts/tram-network.js";
import type { TramNetwork } from "../src/contracts/models.js";
import {
  densityColorHex, departureLabel, estimateWalkMinutes, haversineDistanceMeters, routeLineDepartures,
  segmentFrequency, straightLineRing, straightLineWalkNote, summarizeTramFeed, summarizeTramTimeline,
  tramReferenceDate, TRAM_SCHEDULE_NOTE,
} from "../apps/web/src/tram/analysis.js";

const extensions = "data/fixtures/synthetic/lakehouse-extensions";
const reference = "data/reference/toyama_tram_network.json";
let directory: string;
let repo: DuckDBParquetAdapter;
let synthetic: TramNetwork;
let toyama: TramNetwork;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "toyama-tram-"));
  const fixture = join(directory, "parquet");
  await buildFixture(fixture);
  const extra = await loadLocalExtensions({ extensions });
  synthetic = extra.tramNetwork!;
  toyama = validateTramNetwork(JSON.parse(await readFile(reference, "utf8")), "scheduled");
  repo = new DuckDBParquetAdapter(fixture, undefined, extra);
});

afterAll(async () => {
  await repo?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe("tram network contract", () => {
  it("loads both networks and preserves real line groups and junction references", () => {
    expect(synthetic.dataClassification).toBe("synthetic_fixture");
    expect(toyama.routes.map(({ routeLineId }) => routeLineId)).toEqual(
      ["3001-1", "3002-1", "3003-1", "3004-1", "3005-1", "3006-1"]);
    expect(new Set(toyama.segments.map(({ section }) => section))).toEqual(new Set(["east", "west", "loop", "port"]));
    expect(toyama.segments).toHaveLength(39);
    expect(toyama.majorStopIds).toHaveLength(4);
    expect(toyama.routes.at(-1)?.requireActiveStopId).toBe(toyama.loopRepresentativeStopId);
    const loop = toyama.segments.filter(({ section }) => section === "loop");
    for (const junction of [loop[0].coordinates[0], loop.at(-1)?.coordinates.at(-1)]) {
      expect(toyama.segments.filter(({ section }) => section !== "loop")
        .some(({ coordinates }) => coordinates.some((point) => String(point) === String(junction)))).toBe(true);
    }
  });

  it("rejects wrong classification, malformed coordinates, duplicate IDs and unsafe styles", () => {
    expect(() => validateTramNetwork(toyama, ["synthetic_fixture"])).toThrow("dataClassification");
    expect(() => validateTramNetwork({ ...synthetic, fetchedAtJst: "bad" })).toThrow("fetchedAtJst");
    const [segment] = synthetic.segments;
    const [route] = synthetic.routes;
    for (const coordinates of [[[0, 0]], [[0, 0], [181, 0]], [[0, 0], [0, -91]], [[0, 0], [NaN, 0]]]) {
      expect(() => validateTramNetwork({ ...synthetic, segments: [{ ...segment, coordinates }] })).toThrow("coordinates");
    }
    expect(() => validateTramNetwork({ ...synthetic, segments: [segment, segment] })).toThrow("duplicate segmentId");
    expect(() => validateTramNetwork({ ...synthetic, routes: [route, route] })).toThrow("duplicate routeLineId");
    expect(() => validateTramNetwork({ ...synthetic, routes: [{ ...route, color: "#fff" }] })).toThrow("color");
    expect(() => validateTramNetwork({ ...synthetic, routes: [{ ...route, offsetPx: Infinity }] })).toThrow("offsetPx");
  });

  it("gives the explicit local file precedence and prevents real geometry in a synthetic adapter", async () => {
    const override = await loadLocalExtensions({ extensions, "tram-network": reference });
    expect(override.tramNetwork?.networkId).toBe("toyama-tram");
    expect(() => new DuckDBParquetAdapter(repo.directory, undefined, override)).toThrow("Invalid local tram network");
  });
});

it("matches the Gold rank, Haversine distance and 80 m/min walk estimate", async () => {
  const [cameras, stops] = await Promise.all([
    repo.listLocations({ locationType: LocationType.CAMERA }), repo.listLocations({ locationType: LocationType.TRAM_STOP }),
  ]);
  for (const camera of cameras.items) {
    const origin = [camera.longitude, camera.latitude] as const;
    const expected = stops.items.map((stop) => ({
      id: stop.locationId, meters: haversineDistanceMeters(origin, [stop.longitude, stop.latitude]),
    })).sort((a, b) => a.meters - b.meters || a.id.localeCompare(b.id));
    const { items } = await repo.getLocationTramAccess({ cameraLocationId: camera.locationId });
    expect(items.map((row) => row.stopLocationId)).toEqual(expected.map(({ id }) => id));
    items.forEach((row, index) => {
      expect(row.distanceRank).toBe(index + 1);
      expect(row.distanceMeters).toBeCloseTo(expected[index].meters, 8);
      expect(row.estimatedWalkMinutes).toBeCloseTo(estimateWalkMinutes(expected[index].meters), 8);
    });
    for (const radius of [250, 500]) {
      expect(straightLineRing(origin, radius).every((point) => Math.abs(haversineDistanceMeters(origin, point) - radius) < 0.000001)).toBe(true);
    }
  }
  const { items } = await repo.getLocationTramAccess({ cameraLocationId: "SYN_CAM_01" });
  expect(items[0]).toMatchObject({ stopLocationId: "SYN_STOP_01", distanceRank: 1 });
  expect(items[0].distanceMeters).toBeCloseTo(111.2, 1);
  expect(items[0].estimatedWalkMinutes).toBeCloseTo(1.4, 1);
});

it("distinguishes running, inactive, out-of-feed, terminal and one-way segment lookups", async () => {
  const rows = (await repo.getTransitStopHourly("2026-05-01")).items;
  const feed = summarizeTramFeed(rows);
  const [main, branch] = synthetic.segments;
  expect(segmentFrequency(main, feed.byHour.get(10)!)).toBe(2);
  expect(segmentFrequency(branch, feed.byHour.get(10)!)).toBe(0);
  expect(segmentFrequency(main, feed.byHour.get(12)!)).toBe(0);
  expect(segmentFrequency(main, new Map([["SYN_STOP_01", 2], ["SYN_STOP_02", null]]))).toBeNull();
  expect(segmentFrequency(main, new Map([["SYN_STOP_01", 2]]))).toBeNull();
  expect(routeLineDepartures(synthetic.routes[1], feed.byHour.get(10)!)).toBe(0);
  expect(routeLineDepartures(synthetic.routes[1], new Map([["SYN_STOP_02", 2]]))).toBeNull();
  expect(routeLineDepartures(synthetic.routes[1], new Map([["SYN_STOP_02", 2], ["SYN_STOP_03", 1]]))).toBe(2);
  const terminal = toyama.segments.find((segment) => segment.fromStopId === "3001-C01_01")!;
  expect(terminal.frequencyStopIds).toEqual([terminal.toStopId]);
  expect(segmentFrequency(terminal, new Map([[terminal.fromStopId, 0], [terminal.toStopId, 8]]))).toBe(8);
  const oneWay = toyama.segments.filter(({ section, fromStopId, toStopId }) =>
    section === "east" && [fromStopId, toStopId].includes("3001-C09_01"));
  expect(oneWay.length).toBeGreaterThan(0);
  expect(oneWay.every((segment) => !segment.frequencyStopIds.includes("3001-C09_01"))).toBe(true);
});

it("preserves nulls in the timeline and labels values on their own scale", async () => {
  const { items: rows } = await repo.getTransitStopHourly("2025-05-01");
  const feed = summarizeTramFeed(rows);
  const stops = (await repo.listLocations({ locationType: LocationType.TRAM_STOP })).items;
  const timeline = summarizeTramTimeline(rows, synthetic, stops, 5, 10);
  expect(timeline.counts).toEqual(Array(19).fill(null));
  expect(timeline.count).toBeNull();
  expect(feed.dailyTotals.size).toBe(0);
  expect(departureLabel(null, feed)).toBe("データなし（有効版なし）");
  expect(departureLabel(0, feed)).toBe("0本/時");
  expect([null, 0, 1, 4, 6, 8, 14, 18, 22, 25, 31].map(densityColorHex)).toEqual([
    "#4c6270", "#4c6270", "#2b6be6", "#2b6be6", "#2991f3", "#26b6ff", "#26b6ff", "#5cf2ff", "#5cf2ff", "#d6ffff", "#d6ffff",
  ]);
  expect(TRAM_SCHEDULE_NOTE).toMatch(/GTFS.*予定運行本数.*実乗客数・実運行実績ではありません/);
  expect(straightLineWalkNote(250)).toMatch(/250 m.*直線距離圏.*Haversine.*80 m\/分.*実際の徒歩経路/);
  const days = (await repo.listPedestrianDates()).items;
  expect(tramReferenceDate("2026-05-01", "weekday", days)).toBe("2026-05-01");
  expect(tramReferenceDate("2026-05-04", "weekday", days)).toBe("2026-05-11");
});
