import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unzipSync, zipSync } from "fflate";
import { createTable, datetimeRows, upsert } from "../adapters/parquet-writer.js";
import { FabricLakehouseSnapshotAdapter } from "../adapters/fabric-snapshot.js";
import type { SnapshotManifest } from "../adapters/ports.js";
import { connect, copyParquet, FABRIC_MANIFEST, select, sqlString } from "../adapters/storage.js";
import { TABLES } from "../contracts/schemas.js";
import type { ForecastDay, ForecastResponse } from "../contracts/forecast.js";
import { hourStart } from "../contracts/constants.js";
import { isIsoDate } from "../contracts/dates.js";
import { rangeTargets, timestampJst } from "../passages/receipts.js";
import { buildPassages } from "../passages/snapshot.js";
import { readLocalForecast } from "./local-forecast.js";
import { prepareWeather, installWeather } from "./daily-weather.js";
import { digest, openToyamaArchive, parquetFiles } from "./toyama-archive.js";

// Rebuild the exhibition window from the private ledger, including late corrections.
const first = "2026-12-14";
const last = "2027-01-09";
const holidays = new Set(["2027-01-01"]);
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const unpack = (bytes: Uint8Array) => JSON.parse(Buffer.from(bytes).toString("utf8"));

export function validateBaseDate(date: string | undefined, through: string) {
  // The public baseline already includes observations through Dec 19.
  if (!date || !["2026-12-13", first, "2026-12-19"].includes(date) || date > through) {
    throw new Error("Unexpected base date");
  }
}

export function serviceFor(day: string) {
  if (!isIsoDate(day) || day < first || day > last) throw new Error("Outside the exhibition calendar");
  // calendar_dates.txt also switches the weekday timetable on New Year's Eve.
  return new Date(day).getUTCDay() % 6 === 0 || holidays.has(day) || day === "2026-12-31" ? "土日祝" : "平日";
}

export function extractLedger(bytes: Uint8Array, root: string) {
  let total = 0;
  const files = unzipSync(bytes, { filter: ({ name, originalSize }) => {
    if (!/^(bronze|day-ahead|intraday)\//.test(name) || !/\.(json|csv)$/.test(name)) return false;
    if (name.startsWith("day-ahead/") &&
        !/\/(gold_forecast|gold_weather|gold_outlook|gpu|manifest|gold_forecast_evaluation)\.json$/.test(name)) return false;
    if (!name.split("/").every(part => /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(part)) ||
        (total += originalSize) > 300 * 1024 * 1024) throw new Error("Unsafe ledger member or size");
    return true;
  } });
  for (const [key, data] of Object.entries(files)) {
    const path = join(root, key);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, { flag: "wx" });
  }
}

export function mergeForecast(base: ForecastResponse, ledger: ForecastResponse, through: string) {
  const days = new Map(ledger.days.map(day => [day.day, day]));
  for (const prior of base.days) {
    const current = days.get(prior.day);
    if (prior.recalculated && !current) {
      days.set(prior.day, prior);
      continue;
    }
    if (!current || prior.primary !== current.primary || prior.sites.some(site => {
      const next = current.sites.find(candidate => candidate.locationId === site.locationId);
      return !next || JSON.stringify(site.predictions.latest) !== JSON.stringify(next.predictions.latest) ||
        site.observations?.some((value, hour) => value !== null && next.observations?.[hour] == null);
    })) throw new Error("Lost or changed a published forecast");
  }
  if (days.has(through) && !days.get(through)?.sites.some(site => site.observations?.some(value => value !== null))) {
    throw new Error("Previous day's observations are not available");
  }
  return { days: [...days.values()].sort((a, b) => b.day.localeCompare(a.day)) };
}

export function checkObservations(day: ForecastDay, observed: ReadonlyMap<string, number | null>) {
  const ids = new Set(day.sites.map(site => site.locationId));
  if (ids.size !== 27 || day.sites.length !== 27 || day.sites.some(site => !/^(0[1-9]|1\d|2[0-7])$/.test(site.locationId))) {
    throw new Error("Unexpected camera grid");
  }
  for (const site of day.sites) {
    for (let hour = 0; hour < 24; hour++) {
      const measured = observed.get(hourStart(day.day, hour) + site.locationId);
      if ((site.observations?.[hour] ?? null) !== (measured ?? null)) {
        throw new Error("Ledger and observed passage counts disagree");
      }
    }
  }
}

export async function buildDailyArchive(base: Uint8Array, sha: string, ledger: Uint8Array, now: Date,
  weather?: { current: Uint8Array; seed: Uint8Array }) {
  if (digest(base) !== sha) throw new Error("Base archive hash mismatch");
  const today = timestampJst(now.toISOString()).slice(0, 10);
  const through = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  const end = through > last ? last : through;
  serviceFor(end);
  const root = mkdtempSync(join(tmpdir(), "daily-"));
  try {
    extractLedger(ledger, root);
    const files = unzipSync(base);
    const manifest: SnapshotManifest = unpack(files[FABRIC_MANIFEST]);
    // Recompute the entire daily window from the ledger, including late corrections to the first day.
    const calendar = manifest.generation.transit_target_dates;
    const baseDate = calendar.at(-1);
    validateBaseDate(baseDate, end);
    manifest.generation.transit_target_dates = calendar.filter(day => day < first);
    for (const [name, hash] of parquetFiles(manifest)) {
      if (digest(files[name]) !== hash) throw new Error("Damaged base table");
      const path = join(root, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, files[name], { flag: "wx" });
    }
    const forecast = mergeForecast(unpack(files["forecast.json"]), await readLocalForecast(root), end);
    const met = weather && await prepareWeather(root,weather.current,today,weather.seed);
    if (met) Object.assign(files,met.files);
    const replaced: string[] = [];
    const { db, close } = await connect([root]);
    try {
      const source = (name: string) => {
        const paths = Object.keys(manifest.tables[name].files).map(path => sqlString(join(root, path)));
        return `read_parquet([${paths.join(",")}])`;
      };
      if (met) await installWeather(db, root, met, source("fact_weather_hourly"),
        manifest.generation.primary_weather_source_id, manifest.generation.primary_weather_station_id);
      const cameras = (await select(db, `SELECT location_id, supports_attributes FROM ${source("dim_location")}
        WHERE location_type = 'camera'`)).map(row => ({
        location_id: String(row.location_id), supports_attributes: row.supports_attributes === true,
      }));
      if (cameras.length !== 27) throw new Error("Invalid camera count");
      const range = { from: first, to: end };
      const targets = rangeTargets(range, cameras);
      const dates = [...new Set(targets.map(t => t.date))];
      const additions = dirname(await buildPassages(root, range, targets, timestampJst(now.toISOString())));
      for (const name of ["fact_pedestrian_hourly", "dim_dataset_provenance"]) {
        const path = sqlString(join(additions, name + ".parquet"));
        const columns = name === "fact_pedestrian_hourly"
          ? "* REPLACE (CASE WHEN quality_flag = 'ok' THEN passing_count END AS passing_count)" : "*";
        const keep = name === "fact_pedestrian_hourly"
          ? `observed_date_jst < DATE '${first}'`
          : `(source_id, dataset_version) NOT IN (SELECT source_id, dataset_version FROM ${source("fact_pedestrian_hourly")}
            WHERE observed_date_jst >= DATE '${first}')`;
        await db.run(`CREATE VIEW ${name} AS SELECT * FROM ${source(name)} WHERE ${keep}
          UNION ALL BY NAME SELECT ${columns} FROM read_parquet(${path})
          ${met && name === "dim_dataset_provenance" ? "UNION ALL BY NAME SELECT * FROM weather_sources" : ""}`);
      }
      await createTable(db, TABLES.dim_datetime_jst);
      await upsert(db, TABLES.dim_datetime_jst, datetimeRows(dates, holidays));
      await db.run(`INSERT INTO dim_datetime_jst BY NAME SELECT * FROM ${source("dim_datetime_jst")} WHERE date_jst < DATE '${first}'`);
      // Reuse complete stop-hours by GTFS service ID within this one verified feed.
      await db.run(`CREATE VIEW fact_transit_stop_hourly AS SELECT * FROM ${source("fact_transit_stop_hourly")}
        WHERE service_date_jst < DATE '${first}'
        UNION ALL BY NAME SELECT s.* REPLACE (d.day AS service_date_jst,
          d.day::TIMESTAMP + s.hour_jst * INTERVAL '1 hour' AS observed_at_jst)
        FROM ${source("fact_transit_stop_hourly")} s JOIN (VALUES
          ${dates.map(day => `(DATE '${day}', '${serviceFor(day)}')`).join(",")}) d(day, service)
        ON s.active_service_ids = [d.service] AND d.day BETWEEN s.feed_start_date AND s.feed_end_date
        WHERE s.service_date_jst IN (DATE '2026-12-11', DATE '2026-12-12') AND s.validity_status = 'valid'`);
      await db.run(`CREATE VIEW gold_pedestrian_by_hour_dow AS
        SELECT p.location_id, d.calendar_day_type, d.day_of_week_iso, d.hour_jst, d.is_core_observation_hour,
          avg(p.passing_count) AS average_passing_count, sum(p.passing_count)::BIGINT AS total_passing_count,
          count(p.passing_count) AS valid_sample_count, count(*) FILTER (WHERE p.passing_count IS NULL) AS missing_sample_count,
          count(*) FILTER (WHERE p.passing_count = 0) AS zero_sample_count, p.data_classification
        FROM fact_pedestrian_hourly p JOIN dim_datetime_jst d USING (observed_at_jst) GROUP BY ALL`);
      manifest.generation.transit_target_dates.push(...dates);
      for (const name of ["fact_pedestrian_hourly", "dim_dataset_provenance", "dim_datetime_jst",
        "fact_transit_stop_hourly", "gold_pedestrian_by_hour_dow", ...(met ? ["fact_weather_hourly"] : [])]) {
        const table = manifest.tables[name];
        const key = table.primary_key.join(", ");
        const [{ n, unique_rows }] = await select(db, `SELECT count(*) n, count(DISTINCT (${key})) unique_rows FROM ${name}`);
        if (typeof n !== "number" || unique_rows !== n ||
            (name === "fact_transit_stop_hourly" && n !== manifest.generation.transit_target_dates.length * 39 * 24)) {
          throw new Error("Duplicate key or missing timetable");
        }
        const path = `tables/${name}/part-${table.files[`tables/${name}/part-daily.parquet`] ? "refresh" : "daily"}.parquet`;
        await copyParquet(db, `SELECT * FROM ${name} ORDER BY ${key}`, join(root, path));
        for (const old of Object.keys(table.files)) {
          delete files[old];
          replaced.push(old);
        }
        files[path] = readFileSync(join(root, path));
        table.files = { [path]: digest(files[path]) };
        table.row_count = n;
        delete table.delta;
      }
    } finally {
      close();
    }
    for (const old of replaced) rmSync(join(root, old));
    files[FABRIC_MANIFEST] = json(manifest);
    files["forecast.json"] = json(forecast);
    writeFileSync(join(root, FABRIC_MANIFEST), files[FABRIC_MANIFEST]);
    const local = new FabricLakehouseSnapshotAdapter(root);
    try {
      const dates = await local.listPedestrianDates({ dateFrom: first });
      const previous = unpack(files["dates.json"]);
      const latest = dates.items.at(-1);
      if (previous.items.at(-1)?.observedDateJst !== baseDate || latest?.observedDateJst !== end || !latest.validLocationCount) {
        throw new Error("Missing observation date");
      }
      files["dates.json"] = json({ ...dates, items: [...previous.items.filter((r: { observedDateJst: string }) => r.observedDateJst < first), ...dates.items] });
    } finally {
      await local.close();
    }
    const bytes = zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) });
    const hash = digest(bytes);
    const candidate = await openToyamaArchive(bytes, hash);
    try {
      const counts = await candidate.repository.getPedestrianCounts({ dateFrom: first, dateTo: end });
      const observed = new Map(counts.items.map(row => [row.observedAtJst + row.locationId, row.passingCount]));
      for (const day of forecast.days.filter(d => d.day >= first && d.day <= end)) {
        checkObservations(day, observed);
      }
      if (met) {
        const readings = await candidate.repository.getWeatherHourly({dateFrom: met.end, dateTo: met.end,
          stationId: manifest.generation.primary_weather_station_id});
        if (readings.items.length !== 24 * 6) throw Error("Incomplete weather archive");
      }
      const stops = await candidate.repository.getTransitStopHourly(end);
      if (stops.items.length !== 39 * 24) throw new Error("Missing tram service");
    } finally {
      await candidate.close();
    }
    return { bytes, hash, end, weatherThrough: met?.end };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
