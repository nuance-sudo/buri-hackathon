import type { Location, TramNetwork } from "../../../../src/contracts/models.js";
import { departureLabel, distanceLabel, estimateWalkMinutes, feedLabel, haversineDistanceMeters, TRAM_SCHEDULE_NOTE,
  TRAM_WALK_NOTE, walkLabel } from "./analysis.js";
import type { TramFeed } from "./analysis.js";

export function tramStopPopup(stop: Location, cameras: readonly Location[], network: TramNetwork | undefined,
  feed: TramFeed, hour: number, date: string) {
  const details = document.createElement("div");
  details.className = "map-popup-card tram-stop-popup";
  const append = (tag: "strong" | "p" | "small", content: string) => {
    const element = document.createElement(tag);
    element.textContent = content;
    details.append(element);
  };
  const hourLabel = String(hour).padStart(2, "0") + ":00";
  const count = feed.byHour.get(hour)?.get(stop.locationId);
  const daily = feed.dailyTotals.get(stop.locationId);
  const routeIds = [...(feed.stopRoutes.get(stop.locationId) ?? [])];
  const routeLabels = routeIds.length ? routeIds.map((id) => id.replace(/\(\d+-\d+\)$/, "")) :
    network?.routes.filter((route) => route.coordinates.some(([lon, lat]) => lon === stop.longitude && lat === stop.latitude))
      .map((route) => route.label) ?? [];
  append("strong", stop.displayName);
  append("p", `${date} ${hourLabel} JST · 予定発車 ${departureLabel(count, feed)}`);
  append("p", daily ? `1 日の予定発車 ${daily.count} 本${daily.hours < 24 ? `（収録 ${daily.hours} 時間の合計）` : ""}` :
    "1 日の予定発車 データなし");
  append("p", `通過系統 ${[...new Set(routeLabels)].join("・") || "データなし"}`);
  append("small", feedLabel(feed));
  append("small", TRAM_SCHEDULE_NOTE);
  let nearest: { camera: Location; meters: number } | undefined;
  for (const camera of cameras) {
    const meters = haversineDistanceMeters([stop.longitude, stop.latitude], [camera.longitude, camera.latitude]);
    if (!nearest || meters < nearest.meters) nearest = { camera, meters };
  }
  if (nearest) {
    append("p", `最寄りカメラ ${nearest.camera.displayName} · 直線距離 ${distanceLabel(nearest.meters)} · 徒歩目安 ${walkLabel(estimateWalkMinutes(nearest.meters))}`);
    append("small", TRAM_WALK_NOTE);
  }
  return details;
}
