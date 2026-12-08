import type { Location, PedestrianDateSummary, TramNetwork, TramRouteLine, TramTrackSegment, TransitHour, TransitHourResponse } from "../../../../src/contracts/models.js";

export type TramMode = "density" | "systems";
type Departures = ReadonlyMap<string, number | null>;
type TramReading = TransitHour | TransitHourResponse;
type Position = readonly [number, number];
const EARTH_RADIUS = 6_371_008.8;
const RADIANS = Math.PI / 180;

export const TRAM_SCHEDULE_NOTE = "GTFS に基づく予定運行本数です。実乗客数・実運行実績ではありません。";
export const TRAM_AVERAGE_NOTE = "人流の実測平均とは別に、基準日の予定値を表示します。";
export const TRAM_WALK_NOTE = "参照座標間の Haversine 直線距離です。徒歩目安は 80 m/分換算で、実際の徒歩経路や所要時間とは異なります。";

export function segmentFrequency(segment: TramTrackSegment, departuresByStop: Departures): number | null {
  const values = segment.frequencyStopIds.map((id) => departuresByStop.get(id));
  return values.length && values.every((count) => count != null) ? Math.min(...values) : null;
}

export function routeLineDepartures(route: TramRouteLine, departuresByStop: Departures): number | null {
  if (route.requireActiveStopId) {
    const active = departuresByStop.get(route.requireActiveStopId);
    if (!active) return active ?? null;
  }
  return departuresByStop.get(route.representativeStopId) ?? null;
}

const densityPalette = [
  [1, "#2b6be6"], [4, "#2b6be6"], [8, "#26b6ff"], [14, "#26b6ff"],
  [18, "#5cf2ff"], [22, "#5cf2ff"], [25, "#d6ffff"],
] as const;

export function densityColorHex(count: number | null): string {
  if (!count) return "#4c6270";
  const index = densityPalette.findIndex(([frequency]) => frequency >= count);
  if (index === -1) return densityPalette.at(-1)![1];
  const [high, color] = densityPalette[index];
  if (index === 0 || count === high) return color;
  const [low, lowerColor] = densityPalette[index - 1];
  const weight = (count - low) / (high - low);
  const channels = [1, 3, 5].map((start) => {
    const from = Number.parseInt(lowerColor.slice(start, start + 2), 16);
    const to = Number.parseInt(color.slice(start, start + 2), 16);
    return Math.round(from + (to - from) * weight).toString(16).padStart(2, "0");
  });
  return "#" + channels.join("");
}

export function summarizeTramFeed(rows: readonly TramReading[]) {
  const first = rows[0];
  const byHour = new Map<number, Map<string, number | null>>();
  const dailyTotals = new Map<string, { count: number; hours: number }>();
  const stopRoutes = new Map<string, Set<string>>();
  for (const row of rows) {
    const counts = byHour.get(row.hourJst) ?? new Map<string, number | null>();
    counts.set(row.stopId, row.scheduledDepartures);
    byHour.set(row.hourJst, counts);
    if (row.scheduledDepartures === null) continue;
    const previous = dailyTotals.get(row.stopId) ?? { count: 0, hours: 0 };
    dailyTotals.set(row.stopId, { count: previous.count + row.scheduledDepartures, hours: previous.hours + 1 });
    const routes = stopRoutes.get(row.stopId) ?? new Set<string>();
    for (const id of row.routeIds ?? []) routes.add(id);
    stopRoutes.set(row.stopId, routes);
  }
  return {
    validityStatus: first ? first.validityStatus === "valid" ? "valid" : "outside_feed_validity" : "empty",
    feedVersion: first?.feedVersion ?? null,
    feedStartDate: first?.feedStartDate ?? null, feedEndDate: first?.feedEndDate ?? null, byHour, dailyTotals, stopRoutes,
  } as const;
}

export type TramFeed = ReturnType<typeof summarizeTramFeed>;

export function summarizeTramTimeline(rows: readonly TramReading[] | TramFeed, network: TramNetwork | undefined,
  stops: readonly Location[], firstHour: number, hour = firstHour) {
  const feed = "byHour" in rows ? rows : summarizeTramFeed(rows);
  const representative = stops.find((stop) => stop.locationId === network?.representativeStopId) ?? stops[0];
  const loop = stops.find((stop) => stop.locationId === network?.loopRepresentativeStopId);
  const countAt = (time: number, stop?: Location) => stop ? feed.byHour.get(time)?.get(stop.locationId) ?? null : null;
  const counts = Array.from({ length: 24 - firstHour }, (_, index) => countAt(firstHour + index, representative));
  return {
    counts, maxCount: Math.max(0, ...counts.map((count) => count ?? 0)),
    representativeName: representative?.displayName, count: countAt(hour, representative),
    loopName: loop?.displayName, loopCount: countAt(hour, loop),
  };
}

export function tramReferenceDate(date: string, mode: "date" | "weekday" | "weekend_holiday",
  days: readonly PedestrianDateSummary[]): string {
  if (mode === "date" || days.some((day) => day.observedDateJst === date && day.calendarDayType === mode)) return date;
  return days.reduce((latest, day) =>
    day.calendarDayType === mode && day.validLocationCount > 0 && day.observedDateJst > latest ? day.observedDateJst : latest, "");
}

export function haversineDistanceMeters([lonA, latA]: Position, [lonB, latB]: Position): number {
  const h = Math.sin((latB - latA) * RADIANS / 2) ** 2 +
    Math.cos(latA * RADIANS) * Math.cos(latB * RADIANS) * Math.sin((lonB - lonA) * RADIANS / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function straightLineRing([lon, lat]: Position, radius: number, sides = 64): [number, number][] {
  const arc = radius / EARTH_RADIUS;
  const latitude = lat * RADIANS;
  const ring = Array.from({ length: sides }, (_, index): [number, number] => {
    const bearing = 2 * Math.PI * index / sides;
    const target = Math.asin(Math.sin(latitude) * Math.cos(arc) + Math.cos(latitude) * Math.sin(arc) * Math.cos(bearing));
    const longitude = lon + Math.atan2(Math.sin(bearing) * Math.sin(arc) * Math.cos(latitude),
      Math.cos(arc) - Math.sin(latitude) * Math.sin(target)) / RADIANS;
    return [longitude, target / RADIANS];
  });
  return [...ring, ring[0]];
}

export function estimateWalkMinutes(distanceMeters: number): number {
  return distanceMeters / 80;
}

export const distanceLabel = (meters: number) => `${meters.toFixed(1)} m`;
export const walkLabel = (minutes: number) => `約 ${minutes.toFixed(1)} 分`;
export const straightLineWalkNote = (radiusM: number) =>
  `半径 ${radiusM} m の直線距離圏（徒歩目安 ${walkLabel(estimateWalkMinutes(radiusM))}）。${TRAM_WALK_NOTE}`;
export const departureLabel = (count: number | null | undefined, feed: TramFeed) =>
  count != null ? `${count}本/時` : feed.validityStatus === "outside_feed_validity" ? "データなし（有効版なし）" : "データなし";
export const feedLabel = (feed: TramFeed) =>
  feed.validityStatus === "valid" ? `GTFS 版 ${feed.feedVersion} · ${feed.feedStartDate} 〜 ${feed.feedEndDate}` :
    feed.validityStatus === "outside_feed_validity" ? "対象日に有効な GTFS 版なし（データなし / null）" : "GTFS 予定データなし";
