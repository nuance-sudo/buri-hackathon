import { mkdtemp, readFile, rm, mkdir, writeFile, symlink } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DuckDBParquetAdapter } from "../src/adapters/duckdb-local.js";
import { loadLocalExtensions } from "../src/adapters/local-extensions.js";
import { buildFixture } from "../src/adapters/fixture-builder.js";
import { SnapshotIntegrityError, SnapshotUnavailableError } from "../src/adapters/snapshot-errors.js";
import { buildLambda } from "../src/api/build-lambda.js";
import { createLambdaHandler } from "../src/api/lambda.js";
import { startLocalServer } from "../src/api/local-server.js";
import { handleAnalyticsRequest } from "../src/api/router.js";
import type { AnalyticsService } from "../src/api/types.js";
import { LocationType } from "../src/contracts/enums.js";
import { TRANSIT_NOTE, WALKING_NOTE } from "../src/contracts/constants.js";
import type { AnalyticsResult, PedestrianMapDay } from "../src/contracts/models.js";

let directory: string;
let repository: DuckDBParquetAdapter;
let extended: DuckDBParquetAdapter;
const provider = { getRepository: vi.fn(async () => ({ version: "local-v1", repository })) };
const service: AnalyticsService = { provider, sourceMode: "local-duckdb", allowedOrigin: "http://127.0.0.1:4174" };

function request(path: string, query = "", method = "GET", analytics = service) {
  return handleAnalyticsRequest({ method, path, query: new URLSearchParams(query), requestId: "test-request" }, analytics);
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "toyama-api-test-"));
  const fixture = join(directory, "parquet");
  await buildFixture(fixture);
  repository = new DuckDBParquetAdapter(fixture);
  extended = new DuckDBParquetAdapter(fixture, undefined, await loadLocalExtensions({
    extensions: "data/fixtures/synthetic/lakehouse-extensions",
  }));
});

afterAll(async () => {
  await Promise.all([repository?.close(), extended?.close()]);
  await rm(directory, { recursive: true, force: true });
});

describe("analytics router", () => {
  it("returns health, snapshot metadata and response headers", async () => {
    const response = await request("/health");
    expect(response.statusCode).toBe(200);
    expect(response.headers).toEqual({
      "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
      "x-content-type-options": "nosniff", "x-snapshot-version": "local-v1",
      "access-control-allow-origin": "http://127.0.0.1:4174",
      "access-control-expose-headers": "x-snapshot-version",
    });
    expect(JSON.parse(response.body)).toEqual({
      status: "ok", snapshotVersion: "local-v1", sourceMode: "local-duckdb", timezone: "Asia/Tokyo", crs: "EPSG:4326",
    });
  });

  it("bootstraps the latest observed day from one snapshot with the seven individual GET responses", async () => {
    const getRepository = vi.fn(async () => ({ version: "extended", repository: extended }));
    const getForecast = vi.fn(async () => ({ days: [] }));
    const archive = { ...service, provider: { getRepository }, getForecast };
    const response = await request("/map-bootstrap", "", "GET", archive);
    expect(response.statusCode).toBe(200);
    expect(response.headers).toMatchObject({ "x-snapshot-version": "extended", "cache-control": "no-store" });
    expect(getRepository).toHaveBeenCalledTimes(1);
    expect(getForecast).toHaveBeenCalledTimes(1);
    const read = async (path: string, query = "") => {
      const result = await request(path, query, "GET", archive);
      expect(result.statusCode).toBe(200);
      return JSON.parse(result.body);
    };
    const date = "2026-05-11"; // May 18 is in the calendar but has no observations.
    const period = `dateFrom=${date}&dateTo=${date}`;
    expect(JSON.parse(response.body)).toEqual({
      date, locations: await read("/locations"), dates: await read("/pedestrian-dates"),
      network: await read("/transit-network"), forecast: await read("/forecast"),
      counts: await read("/pedestrian-counts", period), weather: await read("/weather-hourly", period),
      departures: await read("/transit-stop-hourly", `date=${date}`),
    });
  });

  it("rejects unsupported bootstrap requests before reading data and never substitutes a forecast for missing observations", async () => {
    const getRepository = vi.fn(async () => ({ version: "local-v1", repository }));
    const archive = { ...service, provider: { getRepository }, getForecast: async () => ({ days: [] }) };
    expect((await request("/map-bootstrap")).statusCode).toBe(404);
    expect((await request("/map-bootstrap", "date=2026-05-03", "GET", archive)).statusCode).toBe(400);
    expect((await request("/map-bootstrap", "", "POST", archive)).statusCode).toBe(405);
    expect(getRepository).not.toHaveBeenCalled();
    const dates = await repository.listPedestrianDates();
    const index = vi.spyOn(repository, "listPedestrianDates").mockResolvedValueOnce({ ...dates, items: [] });
    try {
      const response = await request("/map-bootstrap", "", "GET", archive);
      expect(response.statusCode).toBe(503);
      expect(JSON.parse(response.body).error.code).toBe("SNAPSHOT_UNAVAILABLE");
    } finally {
      index.mockRestore();
    }
  });

  it("returns the unmodified repository envelope for locations and counts", async () => {
    const locations = await request("/locations", "locationType=camera&areaId=SYN_A");
    expect(locations.statusCode).toBe(200);
    expect(JSON.parse(locations.body)).toEqual(await repository.listLocations({ locationType: LocationType.CAMERA, areaId: "SYN_A" }));

    const counts = await request("/pedestrian-counts", "locationId=SYN_CAM_01&dateFrom=2026-05-02&dateTo=2026-05-04&hourJst=10&coreHoursOnly=true");
    const data = JSON.parse(counts.body);
    expect(counts.statusCode).toBe(200);
    expect(data).toEqual(await repository.getPedestrianCounts({
      locationId: "SYN_CAM_01", dateFrom: "2026-05-02", dateTo: "2026-05-04", hourJst: 10, coreHoursOnly: true,
    }));
    expect(data.items.map((item: { passingCount: number | null }) => item.passingCount)).toEqual([null, 0, 15]);
    expect(data.notes[0]).toContain("延べ通過カウント");
  });

  it("serves compact map readings for one JST month with the same values and metadata as the detailed route", async () => {
    const full = await repository.getPedestrianCounts({ dateFrom: "2026-05-01", dateTo: "2026-05-31" });
    const response = await request("/pedestrian-counts", "month=2026-05");
    expect(response.statusCode).toBe(200);
    expect(response.headers["x-snapshot-version"]).toBe("local-v1");
    expect(response.headers["cache-control"]).toBe("no-store");
    const data = JSON.parse(response.body) as AnalyticsResult<PedestrianMapDay>;
    expect(data).toEqual({ ...full, items: expect.any(Array) });

    const mapReadings = data.items.flatMap(({ locationId, observedDateJst, hours }) =>
      hours.map(([hourJst, passingCount, qualityFlag, noticeText]) =>
        ({ locationId, observedDateJst, hourJst, passingCount, qualityFlag, noticeText })));
    expect(mapReadings).toEqual(full.items.map(({ locationId, observedDateJst, hourJst, passingCount, qualityFlag, noticeText }) =>
      ({ locationId, observedDateJst, hourJst, passingCount, qualityFlag, noticeText })));
    expect(mapReadings.filter((row) => row.locationId === "SYN_CAM_01" && row.hourJst === 10)
      .filter((row) => ["2026-05-02", "2026-05-03", "2026-05-04"].includes(row.observedDateJst))
      .map((row) => row.passingCount)).toEqual([null, 0, 15]);
    expect(response.body.length).toBeLessThan(JSON.stringify(full).length);

    const april = await request("/pedestrian-counts", "month=2026-04");
    expect(april.statusCode).toBe(200);
    const aprilDays = (JSON.parse(april.body) as AnalyticsResult<PedestrianMapDay>).items;
    expect(aprilDays.length).toBeGreaterThan(0);
    expect(aprilDays.every((row) => row.observedDateJst.startsWith("2026-04-"))).toBe(true);
  });

  it.each(["2024-02", "2025-02", "2025-12", "2026-01"])("returns a valid empty response for %s", async month => {
    const response = await request("/pedestrian-counts", `month=${month}`);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({ items: [], dataClassification: "synthetic_fixture" });
  });

  it.each([
    "month=", "month=2026-5", "month=2026-00", "month=2026-13", "month=2026-05-01",
    "month=2026-05&month=2026-05", "month=2026-05&dateFrom=2026-05-01",
    "month=2026-05&locationId=SYN_CAM_01", "month=2026-05&hourJst=10",
  ])("rejects invalid monthly query %s before opening a snapshot", async query => {
    provider.getRepository.mockClear();
    const response = await request("/pedestrian-counts", query);
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({ error: { code: "INVALID_QUERY_PARAMETER" } });
    expect(provider.getRepository).not.toHaveBeenCalled();
  });

  it("serves profiles, daily rollups and primary or auxiliary weather", async () => {
    const read = async (path: string, query: string) => {
      const response = await request(path, query);
      expect(response.statusCode).toBe(200);
      return JSON.parse(response.body);
    };
    const profiles = await read("/pedestrian-profiles", "locationId=SYN_CAM_01&calendarDayType=weekend_holiday&coreHoursOnly=false");
    expect(profiles.items).toEqual(expect.arrayContaining([expect.objectContaining({ hourJst: 0 })]));
    expect(profiles.items.every((row: { calendarDayType: string }) => row.calendarDayType === "weekend_holiday")).toBe(true);
    const days = await read("/pedestrian-dates", "locationId=SYN_CAM_01&dateFrom=2026-05-02&dateTo=2026-05-04");
    expect(days.items).toMatchObject([
      { observedDateJst: "2026-05-02", dayOfWeekJa: "土", validLocationCount: 0, allMissingLocationCount: 1, totalPassingCount: null },
      { observedDateJst: "2026-05-03", validLocationCount: 1, allMissingLocationCount: 0, totalPassingCount: 0 },
      { observedDateJst: "2026-05-04", isNationalHoliday: true, calendarDayType: "weekend_holiday", validLocationCount: 1 },
    ]);
    const weather = await read("/weather-hourly", "dateFrom=2026-05-04&dateTo=2026-05-04&stationId=SYN_MET_01");
    expect(weather.items).toContainEqual(expect.objectContaining({ isPrimarySource: true, stationId: "SYN_MET_01" }));
    const auxiliary = await read("/weather-hourly", "stationId=SYN_MET_AUX&includeAuxiliary=true");
    expect(auxiliary.items).toContainEqual(expect.objectContaining({ stationId: "SYN_MET_AUX", isPrimarySource: false }));
    expect((await read("/weather-hourly", "stationId=SYN_MET_AUX")).items).toEqual([]);
  });

  it("joins extended data by camera and radius, and returns mesh cells by version and bounds", async () => {
    const analytics: AnalyticsService = { ...service, provider: {
      async getRepository() { return { version: "extended", repository: extended }; },
    } };
    const context = await request("/location-context", "locationId=SYN_CAM_01&radiusM=500", "GET", analytics);
    expect(context.statusCode).toBe(200);
    const { items, parkingFacilities, provenance } = JSON.parse(context.body);
    expect(items).toMatchObject([{ locationId: "SYN_CAM_01", radiusM: 500,
      mesh: { statReferenceDate: "2025-06-30" }, urban: { censusNearestVolumeStatus: "r3_local_observed", municipalParkingCount: 2 },
    }]);
    expect(items[0].populationSeries).toHaveLength(5);
    expect(provenance).not.toHaveLength(0);
    expect(parkingFacilities[0].id).toBe("SYN_PARK_01");
    const mesh = await request("/mesh-profiles", "statReferenceDate=2021-06-30&minLon=12.343&maxLon=12.345&maxLat=-23.45", "GET", analytics);
    expect(mesh.statusCode).toBe(200);
    expect(JSON.parse(mesh.body).items).toMatchObject([{ populationTotal: null, statYearLabel: "R3" }]);
    for (const path of ["/location-context", "/mesh-profiles"]) {
      const legacy = await request(path);
      expect(legacy.statusCode).toBe(200);
      expect(JSON.parse(legacy.body)).toMatchObject({ items: [], notes: [expect.stringContaining("準静的都市特徴量")] });
    }
  });

  it("returns the selected GTFS feed, stop filter and nulls outside the feed validity", async () => {
    const success = await request("/transit-stop-hourly", "date=2026-05-04&stopId=SYN_STOP_01");
    expect(success.statusCode).toBe(200);
    const { items, notes, provenance } = JSON.parse(success.body);
    expect(items).toHaveLength(24);
    expect(items.every((row: { stopId: string }) => row.stopId === "SYN_STOP_01")).toBe(true);
    expect(items[10]).toMatchObject({ scheduledDepartures: 0, feedVersion: "SYN_SPECIAL", validityStatus: "valid" });
    expect(items[11]).toMatchObject({ scheduledDepartures: 2, feedStartDate: "2026-05-01", feedEndDate: "2026-05-06" });
    expect(notes).toContain(TRANSIT_NOTE);
    expect(provenance).not.toHaveLength(0);

    const outside = await request("/transit-stop-hourly", "date=2025-05-01");
    expect(outside.statusCode).toBe(200);
    const missing = JSON.parse(outside.body).items;
    expect(missing).toHaveLength(72);
    for (const row of missing) {
      expect(row).toMatchObject({ scheduledDepartures: null, feedVersion: null, validityStatus: "outside_feed_validity" });
    }
  });

  it("ranks camera access and filters the inclusive non-negative distance", async () => {
    const access = await request("/location-tram-access", "cameraLocationId=SYN_CAM_01");
    expect(access.statusCode).toBe(200);
    const { items, notes } = JSON.parse(access.body);
    expect(notes).toEqual(expect.arrayContaining([WALKING_NOTE, TRANSIT_NOTE]));
    expect(items.map((item: { distanceRank: number }) => item.distanceRank)).toEqual([1, 2, 3]);
    expect(items[0]).toMatchObject({ cameraLocationId: "SYN_CAM_01", stopLocationId: "SYN_STOP_01" });
    expect(items[0].distanceMeters).toBeCloseTo(111.2, 1);
    for (const max of [0, items[0].distanceMeters, 200]) {
      const response = await request("/location-tram-access", `cameraLocationId=SYN_CAM_01&maxDistanceMeters=${max}`);
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body).items).toEqual(max === 0 ? [] : [items[0]]);
    }
  });

  it("returns the optional network with provenance and keeps old snapshots readable", async () => {
    const legacy = await request("/transit-network");
    expect(legacy.statusCode).toBe(200);
    expect(JSON.parse(legacy.body)).toMatchObject({ items: [], notes: [expect.stringContaining("路線形状が含まれていません")] });
    const response = await request("/transit-network", "", "GET", { ...service, provider: {
      async getRepository() { return { version: "extended", repository: extended }; },
    } });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      items: [{ networkId: "SYN_TRAM", dataClassification: "synthetic_fixture", representativeStopId: "SYN_STOP_01" }],
      provenance: [{ sourceId: "synthetic-tram-network", contentSha256: expect.stringMatching(/^[a-f0-9]{64}$/) }],
      notes: [TRANSIT_NOTE],
    });
  });

  it.each([
    ["/transit-stop-hourly", ["", "date=2026-02-30", "date=2026-05-04&stopId=++", "date=2026-05-04&date=2026-05-04"]],
    ["/location-tram-access", ["cameraLocationId=", "maxDistanceMeters=-1", "maxDistanceMeters=NaN",
      "maxDistanceMeters=1e999", "maxDistanceMeters=", "maxDistanceMeters=0&maxDistanceMeters=1"]],
    ["/transit-network", ["date=2026-05-04"]],
  ] as const)("rejects invalid TRAM queries and non-GET methods on %s", async (path, invalid) => {
    for (const query of [...invalid, "unknown=1"]) {
      expect((await request(path, query)).statusCode).toBe(400);
    }
    for (const method of ["POST", "OPTIONS", "HEAD"]) {
      const response = await request(path, "", method);
      expect(response.statusCode).toBe(405);
      expect(response.headers.allow).toBe("GET");
    }
  });

  it.each([
    ["/pedestrian-profiles", "calendarDayType=holiday"],
    ["/pedestrian-dates", "dateFrom=2026-05-06&dateTo=2026-05-04"],
    ["/weather-hourly", "includeAuxiliary=1"],
    ["/location-context", "radiusM=250.0"],
    ["/mesh-profiles", "minLon=181"],
    ["/mesh-profiles", "minLat=0&maxLat=-1"],
    ["/mesh-profiles", "statReferenceDate=2026-02-30"],
  ])("validates filters and methods for %s", async (path, query) => {
    for (const invalid of [query, "unknown=1", "locationId=x&locationId=y"]) {
      const response = await request(path, invalid);
      expect(response.statusCode).toBe(400);
      expect(JSON.parse(response.body).error.code).toBe("INVALID_QUERY_PARAMETER");
    }
    const method = await request(path, "", "POST");
    expect(method.statusCode).toBe(405);
    expect(method.headers.allow).toBe("GET");
  });

  it("accepts leap days, hour endpoints, false, and empty results", async () => {
    for (const query of ["dateFrom=2028-02-29&dateTo=2028-02-29&hourJst=0", "locationId=missing&hourJst=23&coreHoursOnly=false"]) {
      const response = await request("/pedestrian-counts", query);
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body).items).toEqual([]);
    }
    const response = await request("/pedestrian-counts", "hourJst=0&coreHoursOnly=false");
    expect(JSON.parse(response.body)).toEqual(await repository.getPedestrianCounts({ hourJst: 0 }));
    expect(JSON.parse((await request("/locations", "areaId=missing")).body).items).toEqual([]);
  });

  it.each([
    ["/health", "unknown=1", "unknown"],
    ["/locations", "unknown=1", "unknown"],
    ["/locations", "areaId=A&%61reaId=A", "areaId"],
    ["/locations", "areaId=++", "areaId"],
    ["/locations", "locationType=CAMERA", "locationType"],
    ["/pedestrian-counts", "locationId=", "locationId"],
    ["/pedestrian-counts", "locationId=x&locationId=y", "locationId"],
    ["/pedestrian-counts", "dateFrom=2026-02-29", "dateFrom"],
    ["/pedestrian-counts", "dateTo=2026-04-31", "dateTo"],
    ["/pedestrian-counts", "dateFrom=20260502", "dateFrom"],
    ["/pedestrian-counts", "dateTo=2026-5-02", "dateTo"],
    ["/pedestrian-counts", "dateFrom=2026-05-04&dateTo=2026-05-02", "dateTo"],
    ...["-1", "24", "25", "01", "1.0", "NaN", "1e0", "%2B1", "1%0A"].map((value) =>
      ["/pedestrian-counts", `hourJst=${value}`, "hourJst"]),
    ["/pedestrian-counts", "coreHoursOnly=TRUE", "coreHoursOnly"],
    ["/pedestrian-counts", "coreHoursOnly=0", "coreHoursOnly"],
    ["/pedestrian-counts", "unknown=1", "unknown"],
    ["/events", "dateFrom=2026-05-05&dateTo=2026-05-04", "dateTo"],
    ["/events", "unknown=1", "unknown"],
  ])("rejects invalid query %s?%s before opening the snapshot", async (path, query, field) => {
    provider.getRepository.mockClear();
    const response = await request(path, query);
    expect(response.statusCode).toBe(400);
    expect(response.headers["x-snapshot-version"]).toBeUndefined();
    expect(JSON.parse(response.body)).toMatchObject({
      error: { code: "INVALID_QUERY_PARAMETER", details: [{ field, reason: expect.any(String) }] }, requestId: "test-request",
    });
    expect(provider.getRepository).not.toHaveBeenCalled();
  });

  it("returns 404 and 405 with a GET Allow header", async () => {
    const unknown = await request("/unknown");
    expect(unknown.statusCode).toBe(404);
    expect(JSON.parse(unknown.body).error.code).toBe("NOT_FOUND");
    for (const method of ["POST", "OPTIONS", "HEAD"]) {
      const response = await request("/health", "", method);
      expect(response.statusCode).toBe(405);
      expect(response.headers.allow).toBe("GET");
      expect(JSON.parse(response.body).error.code).toBe("METHOD_NOT_ALLOWED");
    }
  });

  it.each([
    [new SnapshotUnavailableError("private path"), 503, "SNAPSHOT_UNAVAILABLE"],
    [new SnapshotIntegrityError("private path"), 500, "SNAPSHOT_INTEGRITY_ERROR"],
    [new Error("private path"), 500, "INTERNAL_ERROR"],
  ])("masks private errors in the HTTP response", async (cause, status, code) => {
    const logError = vi.fn();
    const response = await request("/health", "", "GET", {
      ...service, allowedOrigin: undefined, logError,
      provider: { async getRepository() { throw cause; } },
    });
    expect(response.statusCode).toBe(status);
    expect(response.body).not.toContain("private path");
    expect(JSON.parse(response.body)).toMatchObject({ error: { code }, requestId: "test-request" });
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    expect(logError).toHaveBeenCalledWith(cause, "test-request");
  });
});

describe("HTTP entry points", () => {
  it("preserves raw query duplicates and supports the decoded Gateway event parameters", async () => {
    const handle = createLambdaHandler({ ...service, sourceMode: "s3" });
    const event = {
      rawPath: "/locations",
      requestContext: { requestId: "gateway-request", http: { method: "GET", path: "/locations" } },
    };
    const duplicate = await handle({ ...event, rawQueryString: "areaId=SYN_A&areaId=SYN_A",
      queryStringParameters: { areaId: "SYN_A,SYN_A" } });
    expect(duplicate.statusCode).toBe(400);
    expect(JSON.parse(duplicate.body).requestId).toBe("gateway-request");
    const success = await handle({ ...event, queryStringParameters: { areaId: "SYN_A", locationType: "camera" } });
    expect(success.statusCode).toBe(200);
    expect(JSON.parse(success.body).items.map((item: { locationId: string }) => item.locationId)).toEqual(["SYN_CAM_01", "SYN_CAM_02"]);
    const literal = await handle({ ...event, rawQueryString: "areaId=A%2CB" });
    expect(literal.statusCode).toBe(200);
    expect(JSON.parse(literal.body).items).toEqual([]);
  });

  it("serves the API and only allowed frontend paths on loopback", async () => {
    const webRoot = join(directory, "web");
    await mkdir(join(webRoot, "assets"), { recursive: true });
    await writeFile(join(webRoot, "index.html"), "<h1>Toyama</h1>");
    await writeFile(join(webRoot, "assets", "main.js"), "console.log('Toyama');");
    await writeFile(join(webRoot, "assets", "map.worker-05.mjs"), "self.onmessage = null");
    await writeFile(join(webRoot, "assets", "style.test.json"), "{}");
    await writeFile(join(directory, "outside.js"), "not-public");
    await symlink(join(directory, "outside.js"), join(webRoot, "assets", "escape.js"));
    const { server, origin } = await startLocalServer(service, { webRoot });
    try {
      expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:/);
      expect(await (await fetch(origin)).text()).toContain("<h1>Toyama</h1>");
      expect((await fetch(origin + "/assets/main.js")).headers.get("content-type")).toContain("text/javascript");
      expect((await fetch(origin + "/assets/map.worker-05.mjs")).status).toBe(200);
      expect((await fetch(origin + "/assets/style.test.json")).headers.get("content-type")).toContain("application/json");
      expect((await fetch(origin + "/health")).headers.get("x-snapshot-version")).toBe("local-v1");
      expect((await fetch(origin + "/locations?areaId=A&areaId=A")).status).toBe(400);
      for (const path of ["/assets/escape.js", "/assets/../outside.js", "/assets/%2e%2e%2foutside.js"]) {
        const status = await new Promise<number | undefined>((resolve, reject) => {
          get(origin, { path }, (response) => { response.resume(); resolve(response.statusCode); }).on("error", reject);
        });
        expect(status).toBe(404);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("builds a deterministic CJS deployment ZIP without native and local CSV dependencies", async () => {
    const first = await buildLambda(join(directory, "first"));
    const second = await buildLambda(join(directory, "second"));
    const zip = await readFile(first.zipPath);
    expect(zip.equals(await readFile(second.zipPath))).toBe(true);
    const files = unzipSync(zip);
    expect(Object.keys(files)).toEqual(["index.js"]);
    const js = Buffer.from(files["index.js"]).toString();
    expect(js).toContain('require("@aws-sdk/client-s3")');
    expect(js).toContain("module.exports");
    expect(js).not.toMatch(/@duckdb\/|iconv-lite|\.node["']/i);
    expect(first.inputs.every((path) => path.startsWith("src/"))).toBe(true);
  });
});
