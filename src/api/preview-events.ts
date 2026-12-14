import type { AnalyticsRepository, DateRange, LocationFilter } from "../adapters/ports.js";
import type { AnalyticsResult, Event, Location } from "../contracts/models.js";
import { LocationType } from "../contracts/enums.js";

export function withPrototypeEvents(base: AnalyticsRepository, extra: { events: Event[]; venues: Location[] }): AnalyticsRepository {
  // Keep a single receiver for every query. Inheriting a live DuckDB connection
  // via Object.create would split its pending queue when switching views.
  const listEvents = base.listEvents.bind(base);
  const listLocations = base.listLocations.bind(base);
  base.listEvents = async (filter: DateRange = {}): Promise<AnalyticsResult<Event>> => {
    const original = await listEvents(filter);
    const existingNames = new Set(original.items.map((item) => item.eventName));
    const added = extra.events
      .filter((item) => !existingNames.has(item.eventName))
      .map((item) => ({
        ...item,
        sessions: item.sessions.filter((s) =>
          (!filter.dateFrom || s.dateJst >= filter.dateFrom) && (!filter.dateTo || s.dateJst <= filter.dateTo)),
      }))
      .filter((item) => item.sessions.length > 0);
    return { ...original, items: [...original.items, ...added] };
  };
  base.listLocations = async (filter: LocationFilter = {}): Promise<AnalyticsResult<Location>> => {
    const original = await listLocations(filter);
    if (filter.locationType && filter.locationType !== LocationType.EVENT_VENUE) return original;
    if (filter.areaId && filter.areaId !== "toyama") return original;
    const existingIds = new Set(original.items.map((item) => item.locationId));
    const added = extra.venues.filter((venue) => !existingIds.has(venue.locationId));
    return { ...original, items: [...original.items, ...added] };
  };
  return base;
}
