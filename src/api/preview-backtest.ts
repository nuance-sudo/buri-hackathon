import type { AnalyticsRepository } from "../adapters/ports.js";
import { isIsoDate } from "../contracts/dates.js";
import { LocationType, PedestrianQualityFlag } from "../contracts/enums.js";
import type { ForecastDay } from "../contracts/forecast.js";
import { timestampJst } from "../passages/receipts.js";
import type { Predict } from "../passages/update-today.js";

const shift = (day: string, offset: number) =>
  new Date(Date.parse(day) + offset * 86_400_000).toISOString().slice(0, 10);

type Reader = Pick<AnalyticsRepository, "getPedestrianCounts" | "listLocations">;

export async function series(reader: Reader, ids: string[], start: string, days: number) {
  const end = shift(start, days - 1);
  const { items } = await reader.getPedestrianCounts({ dateFrom: start, dateTo: end });
  const grid = new Map(ids.map(id => [id, Array<number | null>(24 * days).fill(null)]));
  const seen = new Set<string>();
  const received = new Set<string>();
  for (const row of items) {
    const slots = grid.get(row.locationId);
    const index = (Date.parse(row.observedDateJst) - Date.parse(start)) / 86_400_000 * 24 + row.hourJst;
    const key = row.locationId + "/" + index;
    if (!slots || !Number.isInteger(index) || index < 0 || index >= slots.length ||
        row.hourJst < 0 || row.hourJst > 23 || seen.has(key)) throw new Error("Invalid historical camera grid");
    seen.add(key);
    if (row.qualityFlag !== PedestrianQualityFlag.MISSING_SOURCE_FILE) received.add(row.locationId);
    if (row.qualityFlag === PedestrianQualityFlag.OK) slots[index] = row.passingCount;
  }
  return { grid, received };
}

/** Historical simulation only. Use the observation dates, not a fictitious issue timestamp or ledger entry. */
export async function previewBacktest(reader: Reader, from: string, to: string, predict: Predict,
  now: () => Date = () => new Date()): Promise<ForecastDay[]> {
  if (!isIsoDate(from) || !isIsoDate(to) || to < from || to >= timestampJst(now().toISOString()).slice(0, 10)) {
    throw new Error("Expected a completed historical date range in JST");
  }
  const cameras = await reader.listLocations({ locationType: LocationType.CAMERA });
  const ids = cameras.items.map(site => site.locationId).sort();
  const result: ForecastDay[] = [];
  for (let day = from; day <= to; day = shift(day, 1)) {
    // The production day-ahead job knows through D-2. Leave gaps on the hourly axis.
    const history = await series(reader, ids, shift(day, -29), 28);
    const { metadata, predictions } = predict({ contexts: Object.fromEntries(history.grid), horizon: 48 });
    if (metadata.model !== "amazon/chronos-3-small" || typeof metadata.revision !== "string" ||
        !metadata.revision) throw new Error("Expected Chronos-3 Small with revision");
    const issuedAt = timestampJst(now().toISOString());
    const actual = await series(reader, ids, day, 1);
    if (!actual.received.size) throw new Error(`No observations for ${day}`);
    const sites = ids.map(locationId => {
      const values = predictions[locationId];
      if (values?.length !== 48 || !Array.from(values).every(v => v === null || Number.isFinite(v) && v >= 0) ||
          history.grid.get(locationId)!.some(v => v !== null) !== values.slice(24).some(v => v !== null)) {
        throw new Error("Invalid historical forecast series");
      }
      return { locationId, predictions: { latest: values.slice(24) },
        observations: actual.received.has(locationId) ? actual.grid.get(locationId)! : null };
    });
    result.push({ day, primary: "chronos_small", publishedAs: "backtest", recalculated: true,
      models: [{ id: "latest", label: "過去検証", issuedAt, version: metadata.revision }], sites });
  }
  return result;
}
