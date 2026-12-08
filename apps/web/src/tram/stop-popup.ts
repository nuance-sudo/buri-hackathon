import type { Location, TramNetwork } from "../../../../src/contracts/models.js";
import { departureLabel, distanceLabel, estimateWalkMinutes, feedLabel, haversineDistanceMeters, walkLabel } from "./analysis.js";
import type { TramFeed } from "./analysis.js";

export function tramStopPopup(stop: Location, cameras: readonly Location[], network: TramNetwork | undefined,
  feed: TramFeed, hour: number, date: string) {
  const details = document.createElement("div");
  details.className = "map-popup-card tram-stop-popup";
  const append = (tag: "strong" | "p" | "small", content: string) => {
    const element = document.createElement(tag);
    element.textContent = content;
    details.append(element);
    return element;
  };
  const hourLabel = String(hour).padStart(2, "0") + ":00";
  const count = feed.byHour.get(hour)?.get(stop.locationId);
  const daily = feed.dailyTotals.get(stop.locationId);
  const routeIds = [...(feed.stopRoutes.get(stop.locationId) ?? [])];
  const routeLabels = routeIds.length ? routeIds.map((id) => id.replace(/\(\d+-\d+\)$/, "")) :
    network?.routes.filter((route) => route.coordinates.some(([lon, lat]) => lon === stop.longitude && lat === stop.latitude))
      .map((route) => route.label) ?? [];
  append("strong", stop.displayName);
  append("p", `${date} ${hourLabel} JST · 予定 ${departureLabel(count, feed)}`);
  append("p", `1 日予定計 ${daily ? `${daily.count} 本` : "データなし"}`);
  append("p", `系統 ${[...new Set(routeLabels)].join("・") || "データなし"}`);
  let nearest: { camera: Location; meters: number } | undefined;
  for (const camera of cameras) {
    const meters = haversineDistanceMeters([stop.longitude, stop.latitude], [camera.longitude, camera.latitude]);
    if (!nearest || meters < nearest.meters) nearest = { camera, meters };
  }
  if (nearest) {
    append("p", `最寄りカメラ ${nearest.camera.displayName}（直線 ${distanceLabel(nearest.meters)}・徒歩目安 ${walkLabel(estimateWalkMinutes(nearest.meters))}）`);
  }
  const version = feedLabel(feed);
  append("small", version).title = version;
  return details;
}
