import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { unzipSync } from "fflate";
import { readJson, sha256 } from "../adapters/files.js";
import { Feed, eventRows, pedigree, primaryWeather, transitHours, USABLE_WEATHER } from "../adapters/normalization.js";
import type { RawEvent, SourceIdentity } from "../adapters/normalization.js";
import { datetimeRows } from "../adapters/parquet-writer.js";
import type { GenerationMetadata } from "../adapters/ports.js";
import { checkRow } from "../adapters/row-contract.js";
import type { Row } from "../adapters/storage.js";
import { CRS } from "../contracts/constants.js";
import { isIsoDate } from "../contracts/dates.js";
import { CoordinatePrecision, DataClassification as D, LocationType } from "../contracts/enums.js";
import type { DataClassification, WeatherQualityFlag } from "../contracts/enums.js";
import { TABLES } from "../contracts/schemas.js";
import { ATTRIBUTION, SOURCE_PAGE, digest, history, normalize, rangeTargets, selectVersion,
  sourceIdentity, timestampJst } from "../passages/receipts.js";
import type { Range, Receipt } from "../passages/receipts.js";

/** A previously acquired file. Paths are relative to the configuration file. */
export interface InputFile {
  path: string;
  sha256: string;
  sourceId: string;
  datasetVersion: string;
  fetchedAtJst: string;
  sourceName: string;
  sourceUrl: string;
  licenseNote: string;
  attributionText: string;
  dataClassification: DataClassification;
  httpStatus?: number;
  ingestionOptions?: Record<string, unknown>;
}

export interface RealInputConfig {
  format: "toyama-analytics-input-v1";
  mode: "real" | "synthetic";
  range: Range;
  asOfJst: string;
  /** When this local selection manifest was recorded, distinct from source acquisition. */
  recordedAtJst: string;
  cameraIds: string[];
  passagesRoot: string;
  locations: InputFile;
  calendar: InputFile;
  weather?: { file: InputFile; format: "obsdl"; stationId: string; stationName?: string }[];
  /** Complete, previously acquired GTFS ZIP archives, including trips and stop_times. */
  transit?: { uid: string; file: InputFile }[];
  /** The research events master, or an array of RawEvent with locations in the location input. */
  events?: InputFile;
}

export interface InputGap {
  domain: "pedestrian" | "weather" | "transit" | "events";
  reason: string;
  date?: string;
  locationId?: string;
  metric?: string;
  missingSlots?: number;
  detail?: string;
}

export interface OriginalInput {
  path: string;
  key: string;
  sha256: string;
}

type JsonObject = Record<string, unknown>;
const nonempty = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const keyOf = (row: Row) => JSON.stringify([row.source_id, row.dataset_version]);
const jsonObject = (value: unknown): value is JsonObject => !!value && typeof value === "object" && !Array.isArray(value);
const shaPattern = /^[0-9a-f]{64}$/;

function url(value: unknown, synthetic: boolean): string {
  assert(nonempty(value), "Missing source URL");
  const parsed = new URL(value);
  assert(["https:", "http:"].includes(parsed.protocol) && !parsed.username && !parsed.password,
    "Source URL must be HTTP(S) without credentials");
  assert(synthetic || !/(?:^|\.)(?:invalid|example\.com|example\.org|example\.net)$/.test(parsed.hostname),
    "Synthetic source URL in real input");
  return value;
}

function assertClassification(value: unknown, synthetic: boolean) {
  if (!jsonObject(value) && !Array.isArray(value)) return;
  for (const [key, item] of Object.entries(value)) {
    if (["data_classification", "dataClassification"].includes(key)) {
      assert(synthetic ? item === D.SYNTHETIC_FIXTURE : item !== D.SYNTHETIC_FIXTURE,
        "Input classification differs from the declared mode");
    }
    if (!synthetic && ["coordinatePrecision", "coordinate_precision"].includes(key)) {
      assert(item !== CoordinatePrecision.SYNTHETIC_REFERENCE, "Synthetic coordinates in real input");
    }
    assertClassification(item, synthetic);
  }
}

function locationsFrom(input: unknown, identity: SourceIdentity): Row[] {
  const entries = Array.isArray(input) ? input : jsonObject(input) ? input.cameras : undefined;
  assert(Array.isArray(entries) && entries.length, "Expected a location array or the camera reference master");
  const columns = TABLES.dim_location.columns.map(column => column.name);
  return entries.map((raw: JsonObject) => {
    assert(jsonObject(raw), "Invalid location entry");
    const row = { ...raw, ...identity,
      coordinate_precision: raw.coordinate_precision ?? raw.coordinatePrecision,
      coordinate_basis_note: raw.coordinate_basis_note ?? raw.coordinateBasisNote };
    return Object.fromEntries(columns.map(name => [name, row[name as keyof typeof row]])) as Row;
  });
}

function place(id: string, type: "tram_stop" | "event_venue", name: unknown, longitude: unknown,
  latitude: unknown, precision: unknown, note: unknown, identity: SourceIdentity): Row {
  for (const coordinate of [longitude, latitude]) {
    assert((typeof coordinate === "number" || nonempty(coordinate)) && Number.isFinite(Number(coordinate)),
      "Missing or invalid location coordinates");
  }
  return { location_id: id, location_type: type, display_name: name, area_id: "toyama", crs: CRS,
    longitude: Number(longitude), latitude: Number(latitude), coordinate_precision: precision,
    coordinate_basis_note: note, camera_count: null, schema_variant: null, supports_attributes: null,
    direction_breakdown_type: null, ...identity } as Row;
}

function readFeed(path: string, uid: string, identity: SourceIdentity): Feed {
  const directory = mkdtempSync(join(tmpdir(), "analytics-gtfs-"));
  try {
    let total = 0;
    const files = unzipSync(readFileSync(path), { filter: ({ name, originalSize }) => {
      assert(/^[A-Za-z0-9_-]+\.txt$/.test(name), `Unexpected GTFS archive member: ${name}`);
      assert((total += originalSize) <= 64 * 1024 * 1024, "GTFS archive exceeds 64 MiB");
      return true;
    } });
    for (const name of ["agency", "feed_info", "routes", "stops", "trips", "stop_times", "calendar", "calendar_dates"]) {
      assert(files[name + ".txt"], `Missing GTFS ${name}.txt`);
    }
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(directory, name), bytes, { flag: "wx" });
    return Feed.read(directory, uid, identity);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Read immutable existing inputs only. This function never fetches or updates a ledger. */
export function loadRealInput(configPath: string, { allowSynthetic = false } = {}) {
  const config = readJson<RealInputConfig>(configPath);
  assert(config?.format === "toyama-analytics-input-v1", "Unsupported analytics input format");
  assert(config.mode === "real" || (config.mode === "synthetic" && allowSynthetic),
    "Synthetic input requires mode=synthetic and allowSynthetic=true");
  const synthetic = config.mode === "synthetic";
  const cutoff = timestampJst(config.asOfJst);
  const recorded = timestampJst(config.recordedAtJst);
  assert(config.range && isIsoDate(config.range.from) && isIsoDate(config.range.to), "Invalid input range");
  assert(Array.isArray(config.cameraIds) && config.cameraIds.length, "Specify cameraIds");
  assert(nonempty(config.passagesRoot), "Specify the existing passagesRoot");
  assert(config.weather === undefined || Array.isArray(config.weather), "Invalid weather input list");
  assert(config.transit === undefined || Array.isArray(config.transit), "Invalid transit input list");
  const base = dirname(resolve(configPath));
  const ledger = realpathSync(resolve(base, config.passagesRoot));
  const sourceRows = new Map<string, Row>();
  const originalFiles = new Map<string, OriginalInput>();
  const receipts: Row[] = [];
  const gaps: InputGap[] = [];
  const classification = (actual: DataClassification) => synthetic ? D.SYNTHETIC_FIXTURE : actual;
  const archive = (path: string, expected?: string, extension = extname(path)) => {
    const hash = sha256(path);
    assert(!expected || hash === expected, `Input SHA-256 mismatch: ${path}`);
    const suffix = /^\.[a-z0-9]+$/.test(extension) ? extension : "";
    const key = `bronze/originals/${hash}${suffix}`;
    originalFiles.set(key, { path, key, sha256: hash });
    return key;
  };
  const addSource = (row: Row) => {
    const key = keyOf(row);
    const prior = sourceRows.get(key);
    assert(!prior || JSON.stringify(prior) === JSON.stringify(row),
      `Conflicting source version: ${row.source_id}/${row.dataset_version}; use a distinct datasetVersion for each file`);
    sourceRows.set(key, row);
    return pedigree(row as unknown as SourceIdentity);
  };
  const fileInput = (file: InputFile, domain: string, expected: DataClassification, encoding: string | null) => {
    assert(jsonObject(file), `Missing ${domain} input metadata`);
    for (const field of ["path", "sourceId", "datasetVersion", "sourceName", "licenseNote", "attributionText"] as const) {
      assert(nonempty(file[field]), `Missing ${domain}.${field}`);
    }
    assert(/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file.sourceId), "Invalid sourceId");
    assert(!["passages", "analytics-input-selection"].includes(file.sourceId), "Reserved sourceId");
    assert(shaPattern.test(file.sha256), `Missing or invalid ${domain} SHA-256`);
    assert(file.dataClassification === classification(expected), `Unexpected ${domain} classification`);
    const fetched = timestampJst(file.fetchedAtJst);
    assert(fetched <= cutoff, `Input acquired after asOfJst: ${file.sourceId}`);
    url(file.sourceUrl, synthetic);
    assert(file.httpStatus === undefined || file.httpStatus === 200, "A supplied original must have HTTP 200 or unknown status");
    const path = realpathSync(resolve(base, file.path));
    const key = archive(path, file.sha256);
    const identity = addSource({ source_id: file.sourceId, dataset_version: file.datasetVersion,
      domain, source_name: file.sourceName, source_url: file.sourceUrl, license_note: file.licenseNote,
      attribution_text: file.attributionText, fetched_at_jst: fetched, data_classification: file.dataClassification,
      content_sha256: file.sha256, notes: "Previously acquired original; SHA-256 verified before normalization." });
    receipts.push({ ...identity, object_path: key, source_url: file.sourceUrl, http_status: file.httpStatus ?? null,
      content_sha256: file.sha256, encoding, ingestion_options: JSON.stringify(file.ingestionOptions ?? {}) });
    return { path, identity };
  };

  const locationInput = fileInput(config.locations, "location", D.ESTIMATED, "utf-8");
  const rawLocations = readJson<unknown>(locationInput.path);
  assertClassification(rawLocations, synthetic);
  const allLocations = locationsFrom(rawLocations, locationInput.identity);
  assert(new Set(allLocations.map(row => row.location_id)).size === allLocations.length, "Duplicate location ID");
  const cameras = config.cameraIds.map(id => {
    const row = allLocations.find(row => row.location_id === id && row.location_type === LocationType.CAMERA);
    assert(row && typeof row.supports_attributes === "boolean", `Unknown or invalid camera: ${id}`);
    return { location_id: id, supports_attributes: row.supports_attributes };
  });
  const targets = rangeTargets(config.range, cameras);
  const days = [...new Set(targets.map(target => target.date))].sort();
  const cameraIds = cameras.map(camera => camera.location_id).sort();
  const inRange = (day: unknown): day is string => typeof day === "string" && day >= config.range.from && day <= config.range.to;
  const rows: Record<string, Row[]> = Object.fromEntries(Object.values(TABLES)
    .filter(table => table.layer === "silver").map(table => [table.name, []]));
  rows.dim_location = allLocations.filter(row => row.location_type !== LocationType.CAMERA || cameraIds.includes(String(row.location_id)));

  const calendarInput = fileInput(config.calendar, "calendar", D.ADMINISTRATIVE_PLAN, "utf-8");
  const calendar = readJson<{ dates: string[]; national_holidays: string[] }>(calendarInput.path);
  assertClassification(calendar, synthetic);
  for (const list of [calendar.dates, calendar.national_holidays]) {
    assert(Array.isArray(list) && list.every(isIsoDate) && new Set(list).size === list.length, "Invalid calendar dates");
  }
  assert(days.every(day => calendar.dates.includes(day)), "Calendar does not cover the requested date range");
  rows.dim_datetime_jst = datetimeRows(days, new Set(calendar.national_holidays));

  const selection = targets.map(target => {
    const records = history(ledger, target);
    const chosen = selectVersion(records, cutoff);
    const directory = join(ledger, "bronze", "receipts", target.date, target.camera.location_id);
    const receiptHashes = new Map<string, string>();
    for (const name of existsSync(directory) ? readdirSync(directory).filter(name => name.endsWith(".json")).sort() : []) {
      const path = join(directory, name);
      const receipt = readJson<Receipt>(path);
      if (receipt.fetched_at_jst > cutoff) continue;
      const receiptObjectKey = archive(path);
      receiptHashes.set(sourceIdentity(receipt).dataset_version, originalFiles.get(receiptObjectKey)!.sha256);
      const originalKey = receipt.content_sha256 === null ? null
        : archive(join(ledger, "bronze", "originals", receipt.content_sha256 + ".csv"), receipt.content_sha256);
      receipts.push({ ...sourceIdentity(receipt), data_classification: classification(D.OBSERVED),
        object_path: originalKey ?? receiptObjectKey,
        source_url: receipt.source_url, http_status: receipt.http_status, content_sha256: receipt.content_sha256,
        encoding: originalKey === null ? "utf-8" : "cp932", ingestion_options: JSON.stringify({ receiptObjectKey,
          ledgerKey: `bronze/receipts/${target.date}/${target.camera.location_id}/${name}`, receipt }) });
    }
    const { selected, latest } = chosen;
    const observed: Row[] = selected ? normalize(ledger, target, selected).map(row => ({
      ...row, data_classification: classification(D.OBSERVED),
    })) : [];
    if (selected) {
      const receiptHash = receiptHashes.get(sourceIdentity(selected).dataset_version);
      assert(receiptHash, "Selected receipt is missing from the archive inputs");
      addSource({ ...sourceIdentity(selected), data_classification: classification(D.OBSERVED), domain: "pedestrian",
        source_name: synthetic ? "Anonymous synthetic passage fixture" : ATTRIBUTION, source_url: selected.source_url,
        license_note: synthetic ? "Anonymous synthetic test data" : `富山市のデータを利用している旨を表示。 ${SOURCE_PAGE}`,
        attribution_text: synthetic ? "Anonymous synthetic passage fixture" : ATTRIBUTION,
        content_sha256: selected.content_sha256 ?? receiptHash,
        notes: selected.content_sha256 === null ? "HTTP 404 receipt SHA-256; no source CSV." : "Original CSV SHA-256." });
      rows.fact_pedestrian_hourly.push(...observed);
    }
    const missingSlots = 24 - observed.filter(row => row.passing_count !== null).length;
    if (missingSlots) gaps.push({ domain: "pedestrian", date: target.date, locationId: target.camera.location_id,
      reason: selected?.status === "available" ? "missing_measurement" : selected?.status ?? latest?.status ?? "not_acquired", missingSlots });
    return { date: target.date, locationId: target.camera.location_id,
      selectedDatasetVersion: selected ? sourceIdentity(selected).dataset_version : null,
      selectedHash: selected?.content_sha256 ?? null, latestStatus: latest?.status ?? null,
      latestFetchedAtJst: latest?.fetched_at_jst ?? null, arrivalsAfter404: chosen.arrivalsAfter404,
      corrections: chosen.corrections, missingSlots, zeroSlots: observed.filter(row => row.passing_count === 0).length };
  });

  let weatherSource = "analytics-input-selection";
  let weatherStation = "not_supplied";
  for (const [index, entry] of (config.weather ?? []).entries()) {
    assert(entry.format === "obsdl" && nonempty(entry.stationId), "Only an explicit obsdl station is supported");
    if (!synthetic) {
      const endpoint = new URL(entry.file.sourceUrl);
      assert(endpoint.hostname === "www.data.jma.go.jp" && endpoint.pathname.startsWith("/risk/obsdl/"),
        "Primary weather must cite the official JMA obsdl source");
    }
    if (index === 0) { weatherSource = entry.file.sourceId; weatherStation = entry.stationId; }
    assert(entry.file.sourceId === weatherSource && entry.stationId === weatherStation,
      "Weather files must share the primary sourceId and stationId");
    const input = fileInput(entry.file, "weather", D.OBSERVED, "cp932");
    rows.fact_weather_hourly.push(...primaryWeather(input.path, entry.stationId, input.identity, entry.stationName)
      .filter(row => inRange(row.observed_date_jst)));
  }
  if (!config.weather?.length) gaps.push({ domain: "weather", reason: "input_not_supplied" });
  else {
    for (const date of days) for (const metric of ["air_temperature_c", "precipitation_mm", "sunshine_hours", "snowfall_cm", "snow_depth_cm"]) {
      const usable = rows.fact_weather_hourly.filter(row => row.observed_date_jst === date && row.metric_key === metric &&
        row.value !== null && USABLE_WEATHER.has(row.quality_flag as WeatherQualityFlag)).length;
      if (usable < 24) gaps.push({ domain: "weather", reason: "missing_or_unusable_metric", date, metric, missingSlots: 24 - usable });
    }
  }

  const feeds = (config.transit ?? []).map(entry => {
    assert(nonempty(entry.uid), "Missing GTFS UID");
    const input = fileInput(entry.file, "transit", D.SCHEDULED, null);
    return readFeed(input.path, entry.uid, input.identity);
  }).sort((a, b) => b.start.localeCompare(a.start) || b.uid.localeCompare(a.uid));
  assert(new Set(feeds.map(feed => feed.uid)).size === feeds.length, "Duplicate GTFS UID");
  const stopIds = new Set(rows.dim_location.filter(row => row.location_type === LocationType.TRAM_STOP).map(row => String(row.location_id)));
  for (const feed of feeds) for (const stop of feed.stops) {
    if (stopIds.has(stop.stop_id)) continue;
    rows.dim_location.push(place(stop.stop_id, "tram_stop", stop.stop_name, stop.stop_lon, stop.stop_lat,
      synthetic ? CoordinatePrecision.SYNTHETIC_REFERENCE : CoordinatePrecision.GTFS_STOP_OFFICIAL,
      `GTFS stops.txt (${feed.uid})`, feed.provenance));
    stopIds.add(stop.stop_id);
  }
  for (const date of days) {
    const feed = feeds.find(feed => feed.covers(date));
    if (!feed) { gaps.push({ domain: "transit", reason: feeds.length ? "no_valid_feed" : "input_not_supplied", date }); continue; }
    rows.fact_transit_stop_hourly.push(...transitHours([feed], [date], feed.stops.map(stop => stop.stop_id), feed.provenance));
  }

  if (config.events) {
    const input = fileInput(config.events, "event", D.SCHEDULED, "utf-8");
    const master = readJson<unknown>(input.path);
    assertClassification(master, synthetic);
    const entries = Array.isArray(master) ? master : jsonObject(master) ? master.events : undefined;
    assert(Array.isArray(entries), "Invalid event master");
    for (const entry of entries as JsonObject[]) {
      let event = entry as unknown as RawEvent;
      let identity = input.identity;
      if (!Array.isArray(master)) {
        const venue = entry.venue as JsonObject;
        assert(jsonObject(venue) && Array.isArray(entry.sessions), "Invalid research event entry");
        const fetched = timestampJst(String(entry.sourceFetchedAt));
        assert(fetched <= cutoff && fetched <= input.identity.fetched_at_jst, "Event acquired after its input version");
        const sourceUrl = url(entry.sourceUrl, synthetic);
        const sourceKey = `${config.events.datasetVersion}:${String(entry.event_id)}`;
        identity = addSource({ ...sourceRows.get(JSON.stringify([config.events.sourceId, config.events.datasetVersion]))!,
          dataset_version: sourceKey, source_url: sourceUrl, fetched_at_jst: fetched });
        const venueFetched = timestampJst(String(venue.sourceFetchedAt));
        assert(venueFetched <= cutoff && venueFetched <= input.identity.fetched_at_jst, "Venue acquired after its input version");
        const venueSource = addSource({ ...sourceRows.get(JSON.stringify([config.events.sourceId, config.events.datasetVersion]))!,
          source_id: config.events.sourceId + "-venues", dataset_version: sourceKey, domain: "location",
          source_url: url(venue.sourceUrl, synthetic), fetched_at_jst: venueFetched, data_classification: classification(D.ESTIMATED) });
        const venueId = `${entry.event_id}_VENUE`;
        rows.dim_location.push(place(venueId, "event_venue", venue.name, venue.longitude, venue.latitude,
          venue.coordinatePrecision, venue.note, venueSource));
        const candidates = new Map<string, JsonObject>();
        for (const candidate of (entry.baselineCandidates ?? []) as JsonObject[]) {
          const day = String(candidate.eventDateJst);
          assert(!candidates.has(day), "Multiple baseline candidates for an event date");
          candidates.set(day, candidate);
        }
        event = { event_id: String(entry.event_id), event_name: String(entry.name), time_precision: entry.timePrecision as RawEvent["time_precision"],
          venue_location_id: venueId, nearby_camera_ids: entry.nearbyCameraIds as string[], source_url: sourceUrl,
          notes: String(entry.note ?? ""), sessions: (entry.sessions as JsonObject[]).map(session => {
            const candidate = candidates.get(String(session.dateJst));
            return { dateJst: String(session.dateJst), startTimeJst: session.startTimeJst as string | null,
              endTimeJst: session.endTimeJst as string | null, ...(candidate ? {
                baselineDateJst: String(candidate.dateJst), comparisonCameraId: String(candidate.cameraId),
                comparisonWindowStartJst: String(candidate.windowStartJst), comparisonWindowEndJst: String(candidate.windowEndJst),
              } : {}) };
          }) };
      }
      url(event.source_url, synthetic);
      const [events, sessions] = eventRows([event], identity);
      const kept = sessions.filter(row => inRange(row.session_date_jst));
      if (!kept.length) continue;
      rows.dim_event.push(...events);
      rows.dim_event_session.push(...kept);
      for (const session of kept) {
        if (session.baseline_date_jst !== null && !inRange(session.baseline_date_jst)) {
          gaps.push({ domain: "events", reason: "baseline_outside_range", date: String(session.session_date_jst),
            detail: `${event.event_id}: ${session.baseline_date_jst}` });
        }
        if (session.comparison_camera_id !== null && !cameraIds.includes(String(session.comparison_camera_id))) {
          gaps.push({ domain: "events", reason: "comparison_camera_not_selected", locationId: String(session.comparison_camera_id),
            date: String(session.session_date_jst), detail: event.event_id });
        }
      }
    }
    gaps.push({ domain: "events", reason: "catalog_not_exhaustive", detail: "Unlisted events and dates do not establish that no event occurred." });
  } else gaps.push({ domain: "events", reason: "input_not_supplied" });

  const configHash = sha256(configPath);
  const configKey = archive(resolve(configPath), configHash, ".json");
  const inputSelection = addSource({ source_id: "analytics-input-selection", dataset_version: configHash,
    domain: "configuration", source_name: "Analytics input selection manifest",
    source_url: `urn:toyama-pulse:analytics-input:${configHash}`, license_note: "Local selection metadata; original source terms remain attached to each source.",
    attribution_text: "TOYAMA PULSE input selection", fetched_at_jst: recorded,
    data_classification: classification(D.ADMINISTRATIVE_PLAN), content_sha256: configHash,
    notes: `Local configuration recorded at the supplied recordedAtJst, not a GTFS acquisition. Archived as ${configKey}.` +
      (!config.weather?.length ? " Weather input was not supplied; this records its selection status, not an observation acquisition." : "") });
  receipts.push({ ...inputSelection, object_path: configKey, source_url: `urn:toyama-pulse:analytics-input:${configHash}`,
    http_status: null, content_sha256: configHash, encoding: "utf-8", ingestion_options: JSON.stringify({ role: "input-selection" }) });
  rows.dim_dataset_provenance = [...sourceRows.values()].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
  const dataClassification = [...new Set(rows.dim_dataset_provenance.map(row => row.data_classification as DataClassification))].sort();
  // checkRow uses the same key helper as the adapters; validate all fields and references before materialization.
  const sourceMap = new Map(rows.dim_dataset_provenance.map(row => [keyOf(row), row]));
  for (const [name, tableRows] of Object.entries(rows)) {
    const table = TABLES[name];
    const keys = new Set<string>();
    for (const row of tableRows) {
      const key = JSON.stringify(table.primaryKey.map(column => row[column]));
      assert(!keys.has(key), `Duplicate primary key in ${name}: ${key}`);
      keys.add(key);
      assert(Object.keys(row).length === table.columns.length, `Unexpected columns in ${name}`);
      checkRow(table, row, sourceMap, synthetic ? D.SYNTHETIC_FIXTURE : dataClassification,
        (_category, field, message) => { throw new Error(`${name}.${field}: ${message}`); });
    }
  }
  const locationIds = new Set(rows.dim_location.map(row => row.location_id));
  for (const event of rows.dim_event) assert(locationIds.has(event.venue_location_id), "Event venue is absent from the location input");
  const generation: GenerationMetadata = { source_format: synthetic ? "synthetic-analytics-ledger-v1" : "existing-acquisition-ledger-v1",
    primary_weather_source_id: weatherSource, primary_weather_station_id: weatherStation,
    transit_target_dates: days, transit_catalog_source_id: inputSelection.source_id,
    calendar_source_id: config.calendar.sourceId, transit_feeds: feeds.map(feed => ({ uid: feed.uid, start: feed.start,
      end: feed.end, agency_names: feed.agencyNames, route_types: [...new Set(feed.routes.map(route => Number(route.route_type)))].sort() })) };
  const sources = rows.dim_dataset_provenance.filter(row => row.source_id !== inputSelection.source_id);
  // asOf and unsuccessful/unchanged rechecks are recorded but do not create a new effective input version.
  const inputFingerprint = digest(JSON.stringify({ format: config.format, mode: config.mode, range: config.range,
    cameraIds, sources, selected: selection.map(({ date, locationId, selectedDatasetVersion }) => ({ date, locationId, selectedDatasetVersion })),
    generation }));
  const report = { format: config.format, mode: config.mode, range: config.range, asOfJst: cutoff, recordedAtJst: recorded, cameraIds,
    inputFingerprint, sources, gaps, selection,
    rowCounts: Object.fromEntries(Object.entries(rows).map(([name, values]) => [name, values.length])) };
  return { rows, generation, dataClassification, report, originals: [...originalFiles.values()].sort((a, b) => a.key.localeCompare(b.key)), receipts };
}
