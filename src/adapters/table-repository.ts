import { CRS, PEDESTRIAN_NOTE, RIPPLE_NOTE, TIMEZONE, TRANSIT_NOTE, WALKING_NOTE } from "../contracts/constants.js";
import { parseDate } from "../contracts/dates.js";
import { LocationType } from "../contracts/enums.js";
import { camelCaseRow } from "../contracts/models.js";
import type {
  AnalyticsResult, Event, EventSession, Location, PedestrianCount, PedestrianProfile, Provenance,
  RippleComparison, SourcedRow, TramAccess, TransitHour, WeatherHour,
} from "../contracts/models.js";
import { transitSlot } from "./transit-slot.js";
import type {
  AccessFilter, DateRange, InspectableSnapshot, LocationFilter, PedestrianFilter, ProfileFilter, RippleFilter,
  SnapshotMetadata, TableDescriptions, WeatherFilter,
} from "./ports.js";
import type { Row, Scalar } from "./storage.js";

export type Filter = [column: string, operator: "=" | ">=" | "<=", value: Scalar | undefined];

export function provenanceKey(sourceId: unknown, version: unknown): string {
  return JSON.stringify([sourceId, version]);
}

function dates(column: string, { dateFrom, dateTo }: DateRange): Filter[] {
  return [
    [column, ">=", dateFrom === undefined ? undefined : parseDate(dateFrom)],
    [column, "<=", dateTo === undefined ? undefined : parseDate(dateTo)],
  ];
}

export abstract class TableAnalyticsRepository implements InspectableSnapshot {
  protected constructor(private readonly metadata: SnapshotMetadata) {}

  abstract describeTables(): Promise<TableDescriptions>;
  protected abstract selectRows(table: string, filters?: Filter[], orderBy?: readonly string[]): Promise<Row[]>;

  get snapshotMetadata(): SnapshotMetadata {
    return structuredClone(this.metadata);
  }

  readTable(name: string): Promise<Row[]> {
    return this.selectRows(name);
  }

  private async models<T>(table: string, filters?: Filter[], orderBy?: readonly string[]): Promise<T[]> {
    const rows = await this.selectRows(table, filters, orderBy);
    // The table's physical schema is independently checked by parity.
    return rows.map((row) => camelCaseRow(row) as T);
  }

  getProvenance(): Promise<Provenance[]> {
    return this.models("dim_dataset_provenance");
  }

  private async result<T extends { dataClassification: SourcedRow["dataClassification"] }>(
    items: T[], domains: readonly string[], notes: readonly string[] = [], sourced = false,
  ): Promise<AnalyticsResult<T>> {
    const allSources = await this.getProvenance();
    let provenance: Provenance[];
    if (sourced && items.length) {
      const keys = new Set(items.map((item) => {
        const source = item as T & Pick<SourcedRow, "sourceId" | "datasetVersion">;
        return provenanceKey(source.sourceId, source.datasetVersion);
      }));
      provenance = allSources.filter((row) => keys.has(provenanceKey(row.sourceId, row.datasetVersion)));
      for (const source of provenance) keys.delete(provenanceKey(source.sourceId, source.datasetVersion));
      if (keys.size) throw new Error(`Snapshot provenance missing for ${[...keys].join(", ")}`);
    } else {
      provenance = allSources.filter((row) => domains.includes(row.domain));
    }
    const classes = [...new Set(items.map((item) => item.dataClassification))].sort();
    if (this.metadata.timezone !== TIMEZONE || this.metadata.crs !== CRS) {
      throw new Error("Snapshot timezone and CRS must match the data contract");
    }
    return {
      timezone: this.metadata.timezone, crs: this.metadata.crs,
      dataClassification: classes.length === 1 ? classes[0] : classes.length ? classes : this.metadata.data_classification,
      provenance, notes: notes.filter((note) => this.metadata.notes?.includes(note)), items,
    };
  }

  async listLocations({ locationType, areaId }: LocationFilter = {}): Promise<AnalyticsResult<Location>> {
    const items = await this.models<Location>("dim_location", [["location_type", "=", locationType], ["area_id", "=", areaId]]);
    return this.result(items, ["location"], [], true);
  }

  async getPedestrianCounts(filter: PedestrianFilter = {}): Promise<AnalyticsResult<PedestrianCount>> {
    const items = await this.models<PedestrianCount>("fact_pedestrian_hourly", [
      ["location_id", "=", filter.locationId], ...dates("observed_date_jst", filter), ["hour_jst", "=", filter.hourJst],
      ["is_core_observation_hour", "=", filter.coreHoursOnly ? true : undefined],
    ]);
    return this.result(items, ["pedestrian"], [PEDESTRIAN_NOTE], true);
  }

  async getPedestrianHourlyProfile({ locationId, coreHoursOnly = true }: ProfileFilter = {}): Promise<AnalyticsResult<PedestrianProfile>> {
    const items = await this.models<PedestrianProfile>("gold_pedestrian_by_hour_dow", [
      ["location_id", "=", locationId], ["is_core_observation_hour", "=", coreHoursOnly ? true : undefined],
    ]);
    return this.result(items, ["pedestrian", "calendar"], [PEDESTRIAN_NOTE]);
  }

  async getTransitStopHourly(targetDateJst: string, stopId?: string): Promise<AnalyticsResult<TransitHour>> {
    const day = parseDate(targetDateJst);
    let items = await this.models<TransitHour>("fact_transit_stop_hourly", [
      ["service_date_jst", "=", day], ["stop_id", "=", stopId],
    ]);
    const generation = this.metadata.generation;
    if (!items.length && !generation.transit_target_dates.includes(day)) {
      const stops = await this.models<Location>("dim_location",
        [["location_type", "=", LocationType.TRAM_STOP], ["location_id", "=", stopId]]);
      if (stops.length && generation.transit_feeds.some(({ start, end }) => start <= day && day <= end)) {
        throw new Error(`Transit date ${day} is within feed validity but was not materialized in this snapshot`);
      }
      const catalog = (await this.getProvenance()).find((source) => source.sourceId === generation.transit_catalog_source_id);
      if (!catalog) throw new Error("Missing transit catalog provenance");
      const source = {
        source_id: catalog.sourceId, dataset_version: catalog.datasetVersion,
        fetched_at_jst: catalog.fetchedAtJst, data_classification: catalog.dataClassification,
      };
      items = stops.flatMap((stop) => Array.from({ length: 24 }, (_, hour) =>
        camelCaseRow(transitSlot(day, stop.locationId, hour, undefined, new Set(), [], source)) as unknown as TransitHour,
      ));
    }
    return this.result(items, ["transit"], [TRANSIT_NOTE], true);
  }

  async getWeatherHourly(filter: WeatherFilter = {}): Promise<AnalyticsResult<WeatherHour>> {
    const items = await this.models<WeatherHour>("fact_weather_hourly", [
      ...dates("observed_date_jst", filter), ["station_id", "=", filter.stationId],
      ["is_primary_source", "=", filter.includeAuxiliary ? undefined : true],
    ]);
    return this.result(items, ["weather"], [], true);
  }

  async listEvents(filter: DateRange = {}): Promise<AnalyticsResult<Event>> {
    const sessions = new Map<string, EventSession[]>();
    const rows = await this.selectRows("dim_event_session", dates("session_date_jst", filter));
    for (const { event_id, session_date_jst, ...row } of rows) {
      const eventId = String(event_id);
      const children = sessions.get(eventId) ?? [];
      children.push(camelCaseRow({ date_jst: session_date_jst, ...row }) as unknown as EventSession);
      sessions.set(eventId, children);
    }
    const events = (await this.models<Omit<Event, "sessions">>("dim_event")).flatMap((event) => {
      const children = sessions.get(event.eventId);
      return children ? [{ ...event, sessions: children }] : [];
    });
    return this.result(events, ["event"], [], true);
  }

  async getLocationTramAccess(filter: AccessFilter = {}): Promise<AnalyticsResult<TramAccess>> {
    const items = await this.models<TramAccess>("gold_location_tram_access", [
      ["camera_location_id", "=", filter.cameraLocationId], ["distance_meters", "<=", filter.maxDistanceMeters],
    ], ["camera_location_id", "distance_rank", "stop_location_id"]);
    return this.result(items, ["location"], [WALKING_NOTE, TRANSIT_NOTE]);
  }

  async getRippleComparison(eventId: string, { requireWeatherMatch = false }: RippleFilter = {}): Promise<AnalyticsResult<RippleComparison>> {
    const items = await this.models<RippleComparison>("gold_ripple_event_comparison", [
      ["event_id", "=", eventId], ["weather_matched", "=", requireWeatherMatch ? true : undefined],
    ]);
    return this.result(items, ["pedestrian", "event", "weather", "calendar"], [PEDESTRIAN_NOTE, RIPPLE_NOTE]);
  }
}
