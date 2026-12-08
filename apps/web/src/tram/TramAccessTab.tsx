import type { Location, TramAccess } from "../../../../src/contracts/models.js";
import { departureLabel, distanceLabel, feedLabel, straightLineWalkNote, TRAM_SCHEDULE_NOTE, walkLabel } from "./analysis.js";
import type { TramFeed } from "./analysis.js";

export interface AccessStop {
  stop: Location;
  access: TramAccess;
  count: number | null;
}

export function accessStops(access: readonly TramAccess[], stops: readonly Location[], feed: TramFeed, hour: number): AccessStop[] {
  const byId = new Map(stops.map((stop) => [stop.locationId, stop]));
  const departures = feed.byHour.get(hour);
  return access.flatMap((entry) => {
    const stop = byId.get(entry.stopLocationId);
    return stop ? [{ stop, access: entry, count: departures?.get(stop.locationId) ?? null }] : [];
  });
}

export function TramAccessTab({ site, radius, entries, hour, feed, focusStop }: {
  site: Location; radius: number; entries?: readonly AccessStop[]; hour: number; feed: TramFeed; focusStop: (stop: Location) => void;
}) {
  const nearest = entries?.[0];
  const inside = entries?.filter(({ access }) => access.distanceMeters <= radius).length;
  return <>
    <div className="tram-access-note" role="note">
      <strong>直線距離圏（実徒歩圏ではありません）</strong>
      <p>{straightLineWalkNote(radius)} 信号・踏切・高低差などは考慮していません。</p>
    </div>
    <section className="context-card tram-nearest">
      <h3>最寄り電停</h3>
      {nearest ? <>
        <strong>{nearest.stop.displayName}</strong>
        <p>直線距離 <b>{distanceLabel(nearest.access.distanceMeters)}</b> · 徒歩目安 <b>{walkLabel(nearest.access.estimatedWalkMinutes)}</b></p>
        <p>{hour} 時台 JST の予定発車 {departureLabel(nearest.count, feed)}</p>
      </> : <p>{entries ? "電停との距離データがありません。" : "電停との距離を取得中…"}</p>}
      <p className="subnote">半径 {radius} m 圏内 {inside ?? "—"} 電停 · カメラ座標精度 {site.coordinatePrecision}</p>
    </section>
    {!!entries?.length && <section className="context-card tram-ranking">
      <h3>直線距離ランキング</h3>
      <table><thead><tr><th scope="col">順位</th><th scope="col">電停</th><th scope="col">直線距離</th>
        <th scope="col">徒歩目安</th><th scope="col">予定発車</th><th scope="col">半径 {radius} m</th></tr></thead>
        <tbody>{entries.map(({ stop, access, count }) => <tr key={stop.locationId} onClick={() => focusStop(stop)}>
          <td>{access.distanceRank}</td><td><button type="button">{stop.displayName}</button></td>
          <td>{distanceLabel(access.distanceMeters)}</td><td>{walkLabel(access.estimatedWalkMinutes)}</td>
          <td>{departureLabel(count, feed)}</td>
          <td><span className="badge" data-inside={access.distanceMeters <= radius}>{access.distanceMeters <= radius ? "圏内" : "圏外"}</span></td>
        </tr>)}</tbody>
      </table>
    </section>}
    <section className="context-card tram-access-source">
      <p>{feedLabel(feed)}</p><p className="subnote">{TRAM_SCHEDULE_NOTE}</p>
    </section>
  </>;
}
