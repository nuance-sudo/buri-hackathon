import type { Location } from "../../../../src/contracts/models.js";
import type { Period } from "../../../../src/conversation/calendar.js";
import type { Selection } from "../../../../src/conversation/contract.js";
import { firstObservationHour } from "../../../../src/conversation/time.js";

// Only the committed selection belongs to the map. The pending question, draft
// and answer parameters stay on their respective panel entries.
export type SharedSelection = Omit<Selection, "places"> & {
  places: Location[];
  version?: string;
  revision: number;
  assistEvent?: string; // Name plus selected days identifies the published edition.
  assistDates?: string[]; // The map always shows date.
  assistForecastDate?: string; // Only the second day of a forecast vs previous week pair.
};

export function initialSelection(sites: Location[], period: string | Period, version?: string, revision = 0): SharedSelection {
  const { date, forecast } = typeof period === "string" ? { date: period, forecast: false } : period;
  return {
    version, revision, view: "home", places: ["17", "20"].map(id => sites.find(p => p.locationId === id)!),
    date, forecast, hour: 11, age: null, metric: "hour", from: firstObservationHour(date), to: 23,
    area: null, all: false, zoom: 0,
  };
}

export function selectSite(base: SharedSelection, site: Location): SharedSelection {
  if (!base.areaIds && !base.all && !base.area && base.places.length === 1 && base.places[0] === site) return base;
  // A point replaces the scope, not the chosen date, time window or attribute.
  return {
    ...base, places: [site], area: null, areaIds: undefined, all: false, zoom: 0,
    view: base.baseline === "week" ? "event" : base.baseline === "usual" ? "usual" : "chart",
  };
}

export function selectHour(base: SharedSelection, hour: number): SharedSelection {
  const first = firstObservationHour(base.date);
  if (!Number.isInteger(hour) || hour < first || hour > 23) throw new Error("Invalid observation hour");
  if (base.metric === "hour" && base.hour === hour && !base.slots) return base;
  // A clock selection collapses a pair or range; a date baseline is independent.
  return {
    ...base, hour, metric: "hour", slots: undefined,
    baseline: base.baseline === "pair" ? undefined : base.baseline,
    ...(hour < base.from || hour > base.to ? { from: first, to: 23 } : {}),
    view: base.view === "home" || base.view === "help" ? "when" : base.view,
  };
}

export function observationWindow(base: Pick<SharedSelection, "date" | "from" | "to" | "hour">, date: string) {
  const first = firstObservationHour(date);
  const fullDay = base.from === firstObservationHour(base.date) && base.to === 23;
  return {
    from: fullDay ? first : Math.max(first, base.from), to: Math.max(first, base.to), hour: Math.max(first, base.hour),
  };
}

export function selectDay(base: SharedSelection, date: string, forecast: boolean, hasAttributes: boolean): SharedSelection {
  const first = firstObservationHour(date);
  const age = forecast || !hasAttributes ? null : base.age;
  const slots = base.slots?.every(hour => hour >= first) ? base.slots : undefined;
  const baseline = base.baseline === "pair" ? (slots ? "pair" : undefined) : (forecast ? undefined : base.baseline);
  return {
    ...base, date, forecast, age, baseline, slots: baseline === "pair" ? slots : undefined,
    ...observationWindow(base, date),
    view: base.areaIds ? "compare" : baseline === "usual" ? "usual" : baseline === "week" ? "event" : "when",
  };
}

export function acceptsReply(
  current: Pick<SharedSelection, "version" | "revision">,
  requestId: number,
  started: Pick<SharedSelection, "version" | "revision"> & { id: number; signal: AbortSignal },
) {
  return !started.signal.aborted && requestId === started.id &&
    current.revision === started.revision && current.version === started.version;
}
