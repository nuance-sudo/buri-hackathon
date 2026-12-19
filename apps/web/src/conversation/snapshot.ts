import type {
  AnalyticsResult,
  Event,
  Location,
  PedestrianCount,
  TramAccess,
  TramNetwork,
  TransitHourResponse,
  WeatherHour,
} from "../../../../src/contracts/models.js";
import { ageLabels } from "../../../../src/passages/attributes.js";
import { useApi } from "../api/client.js";
import { measuredSlots, slotAt } from "../pulse/analysis.js";
import { ageSlots } from "../pulse/attributes.js";
import { summarizeTramFeed } from "../tram/analysis.js";

import { dates as recordedDates } from "../../../../src/conversation/contract.js";
export const dates = [...recordedDates] as string[];
export const labels = [...ageLabels, "男性", "女性"];

function useDay(date: string, snapshot?: { version?: string }) {
  const period = { dateFrom: date, dateTo: date };
  const enabled = Boolean(snapshot);
  const counts = useApi<AnalyticsResult<PedestrianCount>>("pedestrian-counts", period, enabled, snapshot);
  const weather = useApi<AnalyticsResult<WeatherHour>>("weather-hourly", period, enabled, snapshot);
  const departures = useApi<AnalyticsResult<TransitHourResponse>>("transit-stop-hourly", { date }, enabled, snapshot);
  return { counts, weather, departures };
}

export function useDemoData() {
  const cameras = useApi<AnalyticsResult<Location>>("locations", { locationType: "camera" });
  const snapshot = cameras?.result ? cameras : undefined;
  const venues = useApi<AnalyticsResult<Location>>("locations", { locationType: "event_venue" }, !!snapshot, snapshot);
  const stops = useApi<AnalyticsResult<Location>>("locations", { locationType: "tram_stop" }, !!snapshot, snapshot);
  // Spread the initial reads across a few warm API workers. Every batch still uses
  // the snapshot version from the first response, including after a transient 503.
  const network = useApi<AnalyticsResult<TramNetwork>>("transit-network", undefined, !!snapshot, snapshot);
  const placesReady = !!(venues?.result && stops?.result && network?.result);
  const access = useApi<AnalyticsResult<TramAccess>>("location-tram-access", undefined, placesReady, snapshot);
  const events = useApi<AnalyticsResult<Event>>("events", undefined, placesReady, snapshot);
  const previous = useDay(dates[0], events?.result && access?.result ? snapshot : undefined);
  const previousReady = Object.values(previous).every(request => request?.result);
  const current = useDay(dates[1], previousReady ? snapshot : undefined);
  const days = [previous, current];
  const requests = [cameras, venues, stops, network, access, events, ...days.flatMap((day) => Object.values(day))];
  const error = requests.find((request) => request?.error)?.error;
  if (error) return { error };
  if (requests.some((request) => !request?.result)) return {};
  const sites = cameras!.result!.items;
  const event = events!.result!.items.find(
    (e) => e.eventName.includes("スゴ技") && e.sessions.some((s) => s.dateJst === dates[1]),
  );
  const session = event?.sessions.find((s) => s.dateJst === dates[1]);
  const venue = venues!.result!.items.find((v) => v.locationId === event?.venueLocationId);
  const ids = new Set(sites.map((site) => site.locationId));
  if (
    !event ||
    !session ||
    !venue ||
    !["09", "17", "20"].every((id) => ids.has(id)) ||
    days.some((day) => !day.counts!.result!.items.length)
  ) {
    return { error: "6月6日・13日の富山の観測データと催事が必要です。" };
  }
  return {
    data: {
      sites,
      synthetic: cameras!.result!.dataClassification === "synthetic_fixture",
      venue,
      event,
      session: { ...session, baselineDateJst: dates[0], comparisonCameraId: "17" },
      stops: stops!.result!.items,
      network: network!.result!.items[0],
      access: access!.result!.items,
      days: new Map(
        days.map((day, index) => {
          const date = dates[index];
          const rows = day.counts!.result!.items;
          const slots = [measuredSlots(rows), ...labels.map((_, group) => ageSlots(rows, date, sites, group))];
          return [
            date,
            {
              slots,
              weather: day.weather!.result!.items,
              feed: summarizeTramFeed(day.departures!.result!.items),
              hasAttributes: rows.some((row) => row.age30Count != null),
            },
          ];
        }),
      ),
    },
  };
}

export type DemoData = NonNullable<ReturnType<typeof useDemoData>["data"]>;
export interface Selection {
  date: string;
  hour: number;
  age: number | null;
  places: Location[];
}
export interface Aggregate {
  values: Map<string, number | null>;
  label: string;
  unit: string;
}

// Panel, tool results and map pins must agree on missing readings and genuine zeros.
export function reading(data: DemoData, plan: Selection, site: Location, hour: number) {
  const slots = data.days.get(plan.date)!.slots[plan.age === null ? 0 : plan.age + 1];
  const row = slotAt(slots, site, hour);
  if (row.quality === "all_zero_unannotated" || row.quality === "device_outage_notice") return null;
  return row.value;
}
