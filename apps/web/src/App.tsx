import { useEffect, useState } from "react";
import type { ErrorResponse } from "../../../src/api/errors.js";
import type { AnalyticsResult, Location, PedestrianCount, Provenance } from "../../../src/contracts/models.js";

const API_ORIGIN = import.meta.env.VITE_API_ORIGIN?.replace(/\/$/, "") ?? "";
const FROM = "2026-05-02";
const TO = "2026-05-04";
const HOUR = 10;
const EXAMPLE_LOCATION = "SYN_CAM_01";

async function get<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(API_ORIGIN + path, { signal });
  const payload: T | ErrorResponse = await response.json();
  if (!response.ok) {
    const error = (payload as ErrorResponse).error;
    throw new Error(error ? `${error.code} · ${error.message}` : `HTTP ${response.status}`);
  }
  return payload as T;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function classification(value: AnalyticsResult<unknown>["dataClassification"]) {
  return typeof value === "string" ? value : value.join(" / ");
}

function Sources({ items }: { items: Provenance[] }) {
  if (!items.length) return null;
  return (
    <section className="sources" aria-labelledby="sources">
      <h2 id="sources">出典</h2>
      <ul>
        {items.map((item) => (
          <li key={JSON.stringify([item.sourceId, item.datasetVersion])}>
            <strong>{item.sourceName}</strong>
            <span>版 {item.datasetVersion} · 取得 <time dateTime={item.fetchedAtJst}>{item.fetchedAtJst}</time></span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function App() {
  const [locations, setLocations] = useState<AnalyticsResult<Location>>();
  const [locationId, setLocationId] = useState(EXAMPLE_LOCATION);
  const [locationsError, setLocationsError] = useState<string>();
  const [observation, setObservation] = useState<{ locationId: string; result?: AnalyticsResult<PedestrianCount>; error?: string }>();
  const data = observation?.locationId === locationId ? observation : undefined;

  useEffect(() => {
    const controller = new AbortController();
    get<AnalyticsResult<Location>>("/locations?locationType=camera", controller.signal).then((result) => {
      setLocations(result);
      setLocationId((current) => result.items.some((item) => item.locationId === current)
        ? current : result.items[0]?.locationId ?? "");
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setLocationsError(message(error));
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!locationId) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ locationId, dateFrom: FROM, dateTo: TO, hourJst: String(HOUR) });
    get<AnalyticsResult<PedestrianCount>>(`/pedestrian-counts?${query}`, controller.signal).then((result) => {
      if (!controller.signal.aborted) setObservation({ locationId, result });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setObservation({ locationId, error: message(error) });
    });
    return () => controller.abort();
  }, [locationId]);

  const location = locations?.items.find((item) => item.locationId === locationId);
  const provenance = new Map(
    [...(locations?.provenance ?? []), ...(data?.result?.provenance ?? [])]
      .map((item) => [JSON.stringify([item.sourceId, item.datasetVersion]), item]),
  );
  const metadata = data?.result ?? locations;
  return (
    <>
      <header className="site-header">
        <div className="frame brand">TOYAMA <span>PULSE</span></div>
      </header>
      <main className="frame">
        <div className="page-heading">
          <div>
            <h1>人流観測</h1>
            <p>{FROM} ～ {TO} · {HOUR}:00–{HOUR + 1}:00 JST</p>
          </div>
          {metadata && <span className="classification" aria-label="データ区分">{classification(metadata.dataClassification)}</span>}
        </div>
        <div className="panels">
          <section className="panel location" aria-labelledby="location-heading">
            <h2 id="location-heading">観測地点</h2>
            <label htmlFor="location">カメラ地点</label>
            <select id="location" value={location?.locationId ?? ""} disabled={!locations?.items.length}
              onChange={(event) => {
                setObservation(undefined);
                setLocationId(event.target.value);
              }}>
              {!locations?.items.length && <option value="">地点データなし</option>}
              {locations?.items.map((item) => <option key={item.locationId} value={item.locationId}>{item.displayName}</option>)}
            </select>
            {locationsError && <p role="alert" className="error">{locationsError}</p>}
            {location && (
              <dl className="location-details">
                <div><dt>エリア</dt><dd>{location.areaId ?? "—"}</dd></div>
                <div><dt>経度</dt><dd>{location.longitude ?? "—"}</dd></div>
                <div><dt>緯度</dt><dd>{location.latitude ?? "—"}</dd></div>
                <div><dt>座標精度</dt><dd>{location.coordinatePrecision}</dd></div>
                <div><dt>座標参照系</dt><dd>{metadata?.crs}</dd></div>
              </dl>
            )}
          </section>
          <section className="panel counts" aria-labelledby="counts-heading">
            <h2 id="counts-heading">延べ通過カウント</h2>
            {data?.error && <p role="alert" className="error">{data.error}</p>}
            {locationId && !data && <p role="status">観測データを取得中…</p>}
            {data?.result && (
              <>
                <table>
                  <thead><tr><th scope="col">観測日</th><th scope="col">通過数</th><th scope="col">品質フラグ</th></tr></thead>
                  <tbody>
                    {data.result.items.map((item) => (
                      <tr key={item.observedAtJst}>
                        <th scope="row"><time dateTime={item.observedDateJst}>{item.observedDateJst}</time></th>
                        <td className={item.passingCount === null ? "missing" : "value"}>
                          {item.passingCount === null ? "未計測" : `${item.passingCount} 人`}
                        </td>
                        <td className="quality">{item.qualityFlag}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {data.result.items.length === 0 && <p>条件に一致する観測枠がありません。</p>}
                {data.result.notes.map((note) => <p className="note" key={note}>{note}</p>)}
              </>
            )}
          </section>
        </div>
        <Sources items={[...provenance.values()]} />
        {metadata && <p className="timezone">観測時刻のタイムゾーン <span>{metadata.timezone}</span></p>}
      </main>
    </>
  );
}
