import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unzipSync } from "fflate";
import { FabricLakehouseSnapshotAdapter } from "../adapters/fabric-snapshot.js";
import { SnapshotIntegrityError } from "../adapters/snapshot-errors.js";
import { FABRIC_MANIFEST } from "../adapters/storage.js";
import { loadLocalExtensions } from "../adapters/local-extensions.js";
import type { SnapshotManifest } from "../adapters/ports.js";
import type { ForecastResponse } from "../contracts/forecast.js";
import type { SkyHour } from "../contracts/models.js";
import { withPrototypeEvents } from "./preview-events.js";

const tables = [
  "dim_dataset_provenance", "dim_location", "dim_datetime_jst", "dim_event", "dim_event_session",
  "fact_pedestrian_hourly", "fact_weather_hourly", "fact_transit_stop_hourly",
  "gold_location_tram_access", "gold_pedestrian_by_hour_dow",
];

export function parquetFiles(manifest: SnapshotManifest) {
  const files = new Map<string, string>();
  for (const name of tables) {
    const parts = Object.entries(manifest.tables[name].files);
    if (!parts.length) throw new SnapshotIntegrityError("Missing preview table");
    for (const [path, sha] of parts) {
      if (!new RegExp(`^tables/${name}/part-[a-zA-Z0-9_-]+[.]parquet$`).test(path)) {
        throw new SnapshotIntegrityError("Invalid Parquet path");
      }
      files.set(path, sha);
    }
  }
  return files;
}

export function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function openToyamaArchive(bytes: Uint8Array, sha: string) {
  if (digest(bytes) !== sha) throw new SnapshotIntegrityError("Invalid preview archive hash");
  const files = unzipSync(bytes);
  const read = (name: string) => JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(files[name]));
  const parts = parquetFiles(read(FABRIC_MANIFEST));
  const directory = await mkdtemp(join(tmpdir(), "toyama-"));
  try {
    // Only write known filenames below a fresh private directory.
    for (const name of [FABRIC_MANIFEST, ...parts.keys(), "gold_mesh_profile.json",
      "gold_location_mesh_features.json", "gold_location_urban_structure.json", "parking-reference.json", "tram-network.json"]) {
      const path = join(directory, name);
      const data = files[name];
      if (!data || (parts.has(name) && digest(data) !== parts.get(name))) {
        throw new SnapshotIntegrityError("Invalid preview file");
      }
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, data, { flag: "wx" });
    }
    const extra = read("events.json");
    const dates = read("dates.json");
    const forecast: ForecastResponse = read("forecast.json");
    const base = new FabricLakehouseSnapshotAdapter(directory, await loadLocalExtensions({ extensions: directory }));
    const repository = withPrototypeEvents(base, extra);
    if (files["weather/week.json"]) {
      const week: { hours: SkyHour[]; issued: string; source: string } = read("weather/week.json");
      const observed = base.getWeatherHourly.bind(base);
      repository.getWeatherHourly = async (filter = {}) => {
        const result = await observed(filter);
        if (filter.stationId && filter.stationId !== base.snapshotMetadata.generation.primary_weather_station_id) return result;
        const hours = week.hours.filter(({time}) => (!filter.dateFrom || time.slice(0,10) >= filter.dateFrom)
          && (!filter.dateTo || time.slice(0,10) <= filter.dateTo));
        return { ...result, weatherForecast: { ...week, hours } };
      };
    }
    const listDates = base.listPedestrianDates.bind(base);
    // Avoid materializing a year of hourly rows each time the calendar is opened.
    repository.listPedestrianDates = async (filter = {}) =>
      filter.dateFrom || filter.dateTo || filter.locationId ? listDates(filter) : dates;
    return { repository, metadata: base.snapshotMetadata, forecast, async close() {
      await base.close();
      await rm(directory, { recursive: true, force: true });
    } };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
