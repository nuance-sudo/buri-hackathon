import { CRS, PEDESTRIAN_NOTE, RIPPLE_NOTE, TIMEZONE, TRANSIT_NOTE, WALKING_NOTE } from "../contracts/constants.js";
import { parseDate } from "../contracts/dates.js";
import { LocationType } from "../contracts/enums.js";
import { camelCaseRow } from "../contracts/models.js";
import type {
  AnalyticsResult, CalendarDayType, Event, EventSession, Location, LocationContextItem, LocationContextResult,
  LocationMeshFeature, LocationUrbanStructure, MeshProfileItem, PedestrianCount, PedestrianDateSummary,
  PedestrianMapDay, PedestrianMapRow, PedestrianProfile, Provenance,
  RippleComparison, SourcedRow, TramAccess, TramNetwork, TransitHour, WeatherHour,
} from "../contracts/models.js";
import { EXTENSION_UNAVAILABLE, MESH_NOTE, TRAM_NETWORK_UNAVAILABLE, URBAN_NOTE, extensionProvenance, tramNetworkProvenance } from "./extensions.js";
import type { ExtensionData } from "./extensions.js";
import { MUNICIPAL_PARKING_SCOPE } from "../contracts/static-features.js";
import type { StaticFeatureTable } from "../contracts/static-features.js";
import { transitSlot } from "./transit-slot.js";
import type {
  AccessFilter, ContextFilter, DateRange, InspectableSnapshot, LocationFilter, MeshFilter, PedestrianDateFilter,
  PedestrianFilter, ProfileFilter, RippleFilter,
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
  private readonly meshDates: string[];
  private readonly extensionSources = new Map<StaticFeatureTable, Provenance[]>();

  protected constructor(private readonly metadata: SnapshotMetadata,
    protected readonly extensions: ExtensionData = { tables: {} }) {
    this.meshDates = [...new Set((extensions.tables.gold_mesh_profile ?? []).map((row) => String(row.stat_reference_date)))].sort();
  }

  abstract describeTables(): Promise<TableDescriptions>;
  protected abstract selectRows(table: string, filters?: Filter[], orderBy?: readonly string[], columns?: readonly string[]): Promise<Row[]>;

  get snapshotMetadata(): SnapshotMetadata {
    return structuredClone(this.metadata);
  }

  readTable(name: string): Promise<Row[]> {
    return this.selectRows(name);
  }

  private async models<T>(table: string, filters?: Filter[], orderBy?: readonly string[], columns?: readonly string[]): Promise<T[]> {
    const rows = await this.selectRows(table, filters, orderBy, columns);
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

  async getPedestrianMapMonth(month: string): Promise<AnalyticsResult<PedestrianMapDay>> {
    const dateFrom = parseDate(`${month}-01`);
    const lastDay = new Date(`${dateFrom}T00:00:00Z`);
    lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
    const dateTo = lastDay.toISOString().slice(0, 10);
    const rows = await this.models<PedestrianMapRow & Pick<SourcedRow, "dataClassification" | "sourceId" | "datasetVersion">>(
      "fact_pedestrian_hourly", dates("observed_date_jst", { dateFrom, dateTo }), undefined,
      ["location_id", "observed_date_jst", "hour_jst", "passing_count", "quality_flag", "notice_text",
        "data_classification", "source_id", "dataset_version"],
    );
    const envelope = await this.result(rows, ["pedestrian"], [PEDESTRIAN_NOTE], true);
    const days: (Omit<PedestrianMapDay, "hours"> & { hours: PedestrianMapDay["hours"][number][] })[] = [];
    for (const row of rows) {
      // The table's primary key orders its rows by location, date, and hour.
      let day = days.at(-1);
      if (day?.locationId !== row.locationId || day.observedDateJst !== row.observedDateJst) {
        day = { locationId: row.locationId, observedDateJst: row.observedDateJst, hours: [] };
        days.push(day);
      }
      day.hours.push([row.hourJst, row.passingCount, row.qualityFlag, row.noticeText]);
    }
    return { ...envelope, items: days };
  }

  async getPedestrianHourlyProfile({ locationId, coreHoursOnly = true, calendarDayType }: ProfileFilter = {}): Promise<AnalyticsResult<PedestrianProfile>> {
    const items = await this.models<PedestrianProfile>("gold_pedestrian_by_hour_dow", [
      ["location_id", "=", locationId], ["is_core_observation_hour", "=", coreHoursOnly ? true : undefined],
      ["calendar_day_type", "=", calendarDayType],
    ]);
    return this.result(items, ["pedestrian", "calendar"], [PEDESTRIAN_NOTE]);
  }

  async listPedestrianDates(filter: PedestrianDateFilter = {}): Promise<AnalyticsResult<PedestrianDateSummary>> {
    const [calendar, observations] = await Promise.all([
      this.selectRows("dim_datetime_jst", [...dates("date_jst", filter), ["hour_jst", "=", 0]]),
      this.selectRows("fact_pedestrian_hourly", [
        ["location_id", "=", filter.locationId], ...dates("observed_date_jst", filter),
      ], undefined, ["observed_date_jst", "location_id", "passing_count", "data_classification"]),
    ]);
    const daily = new Map<string, { classification: SourcedRow["dataClassification"]; locations: Map<string, number | null> }>();
    for (const row of observations) {
      const date = String(row.observed_date_jst);
      const location = String(row.location_id);
      let day = daily.get(date);
      if (!day) {
        day = { classification: row.data_classification as SourcedRow["dataClassification"], locations: new Map() };
        daily.set(date, day);
      }
      const prior = day.locations.get(location) ?? null;
      day.locations.set(location, row.passing_count === null ? prior : (prior ?? 0) + Number(row.passing_count));
    }
    const items = calendar.flatMap((row) => {
      const observedDateJst = String(row.date_jst);
      const day = daily.get(observedDateJst);
      if (!day) return [];
      const valid = [...day.locations.values()].filter((count) => count !== null);
      return [{
        observedDateJst, dayOfWeekIso: Number(row.day_of_week_iso), dayOfWeekJa: String(row.day_of_week_ja),
        isWeekend: row.is_weekend === true, isNationalHoliday: row.is_national_holiday === true,
        calendarDayType: row.calendar_day_type as CalendarDayType, validLocationCount: valid.length,
        allMissingLocationCount: day.locations.size - valid.length,
        totalPassingCount: valid.length ? valid.reduce((sum, count) => sum + count, 0) : null,
        dataClassification: day.classification,
      }];
    });
    return this.result(items, ["pedestrian", "calendar"], [PEDESTRIAN_NOTE]);
  }

  async getLocationContext({ locationId, radiusM }: ContextFilter = {}): Promise<LocationContextResult> {
    const { tables, parkingFacilities } = this.extensions;
    const meshRows = tables.gold_location_mesh_features ?? [];
    const urbanRows = tables.gold_location_urban_structure ?? [];
    const groups = new Map<string, { mesh: LocationMeshFeature[]; urban: LocationUrbanStructure[] }>();
    const matches = (row: Row) => (!locationId || row.location_id === locationId) && (!radiusM || row.radius_m === radiusM);
    const matchingMesh = meshRows.filter(matches);
    const matchingUrban = urbanRows.filter(matches);
    for (const [rows, section] of [[matchingMesh, "mesh"], [matchingUrban, "urban"]] as const) {
      for (const row of rows) {
        const key = JSON.stringify([row.location_id, row.radius_m]);
        const group = groups.get(key) ?? { mesh: [], urban: [] };
        const model = camelCaseRow(row);
        if (section === "mesh") group.mesh.push(model as unknown as LocationMeshFeature);
        else group.urban.push(model as unknown as LocationUrbanStructure);
        groups.set(key, group);
      }
    }
    const byDate = (a: { statReferenceDate: string }, b: { statReferenceDate: string }) =>
      a.statReferenceDate.localeCompare(b.statReferenceDate);
    const items: LocationContextItem[] = [...groups.values()].map(({ mesh, urban }) => {
      mesh.sort(byDate);
      urban.sort(byDate);
      const latestMesh = mesh.at(-1) ?? null;
      const latestUrban = urban.at(-1) ?? null;
      const { locationId, radiusM, dataClassification } = (latestMesh ?? latestUrban)!;
      return { locationId, radiusM, dataClassification, mesh: latestMesh, populationSeries: mesh, urban: latestUrban };
    }).sort((a, b) => a.locationId.localeCompare(b.locationId) || a.radiusM - b.radiusM);
    const provenance = [
      ...this.sourcesForExtension("gold_location_mesh_features", matchingMesh),
      ...this.sourcesForExtension("gold_location_urban_structure", matchingUrban),
    ];
    const available = tables.gold_location_mesh_features !== undefined || tables.gold_location_urban_structure !== undefined;
    return this.extendedResult(items, provenance, available
      ? [...(matchingMesh.length ? [MESH_NOTE] : []), ...(matchingUrban.length ? [URBAN_NOTE, MUNICIPAL_PARKING_SCOPE] : [])]
      : [EXTENSION_UNAVAILABLE], parkingFacilities);
  }

  async getMeshProfiles(filter: MeshFilter = {}): Promise<AnalyticsResult<MeshProfileItem>> {
    const rows = this.extensions.tables.gold_mesh_profile;
    if (!rows) return this.extendedResult([], [], [EXTENSION_UNAVAILABLE]);
    const reference = filter.statReferenceDate ?? this.meshDates.at(-1);
    const bounds = { ...filter };
    const hasBounds = [bounds.minLon, bounds.maxLon, bounds.minLat, bounds.maxLat].some((value) => value !== undefined);
    if (!hasBounds && rows.length > 2000) {
      const { items } = await this.listLocations({ locationType: LocationType.CAMERA });
      if (items.length) {
        bounds.minLon = Math.min(...items.map((site) => site.longitude)) - 0.008;
        bounds.maxLon = Math.max(...items.map((site) => site.longitude)) + 0.008;
        bounds.minLat = Math.min(...items.map((site) => site.latitude)) - 0.006;
        bounds.maxLat = Math.max(...items.map((site) => site.latitude)) + 0.006;
      }
    }
    const selected = rows.filter((row) => row.stat_reference_date === reference &&
      Number(row.center_longitude) >= (bounds.minLon ?? -180) && Number(row.center_longitude) <= (bounds.maxLon ?? 180) &&
      Number(row.center_latitude) >= (bounds.minLat ?? -90) && Number(row.center_latitude) <= (bounds.maxLat ?? 90));
    const items = selected.map((row) => camelCaseRow(row) as unknown as MeshProfileItem);
    return this.extendedResult(items, this.sourcesForExtension("gold_mesh_profile", selected),
      [MESH_NOTE, ...(!hasBounds && bounds.minLon !== undefined ? ["既定では観測地点周辺のメッシュを表示します。"] : [])]);
  }

  private sourcesForExtension(name: StaticFeatureTable, rows: readonly Row[]): Provenance[] {
    if (!rows.length) return [];
    let sources = this.extensionSources.get(name);
    if (!sources) {
      sources = extensionProvenance(name, this.extensions.tables[name] ?? []);
      this.extensionSources.set(name, sources);
    }
    const versions = new Set(rows.map((row) => String(row.dataset_version)));
    return sources.filter((source) => versions.has(source.datasetVersion));
  }

  private extendedResult<T extends { dataClassification: SourcedRow["dataClassification"] }>(
    items: T[], provenance: Provenance[], notes: string[], parkingFacilities?: ExtensionData["parkingFacilities"],
  ): AnalyticsResult<T> & { parkingFacilities?: ExtensionData["parkingFacilities"] } {
    const classes = [...new Set(items.map((item) => item.dataClassification))].sort();
    return { timezone: TIMEZONE, crs: CRS,
      dataClassification: classes.length === 1 ? classes[0] : classes.length ? classes : this.metadata.data_classification,
      items, provenance, notes, ...(parkingFacilities?.length ? { parkingFacilities } : {}) };
  }

  async getTramNetwork(): Promise<AnalyticsResult<TramNetwork>> {
    const network = this.extensions.tramNetwork;
    return network ? this.extendedResult([network], [tramNetworkProvenance(network)], [TRANSIT_NOTE]) :
      this.extendedResult([], [], [TRAM_NETWORK_UNAVAILABLE]);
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
