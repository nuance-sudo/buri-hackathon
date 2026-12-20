import { dayAheadInputs, readDayAhead } from "./day-ahead.js";
import { cameras } from "./runtime.js";

// Reconstruct the original issue, even if the ledger now contains later corrections.
export function comparisonInput(root: string, day: string) {
  const forecast = readDayAhead(root, day);
  if (forecast.primary_model !== "chronos_small") throw new Error("Expected a Small publication");
  const selected = cameras.filter(camera => forecast.location_ids.includes(camera.location_id));
  const { inputs, contexts, locationIds } = dayAheadInputs(root, selected,
    forecast.cutoff_jst.slice(0, 10), forecast.cutoff_jst);
  if (JSON.stringify(inputs) !== JSON.stringify(forecast.inputs) ||
      JSON.stringify(locationIds) !== JSON.stringify(forecast.location_ids)) {
    throw new Error("Cannot reproduce the published forecast inputs");
  }
  const base = Object.fromEntries(locationIds.map(id => [id, forecast.rows
    .filter(row => row.location_id === id && row.model === "chronos_small")
    .sort((a, b) => a.target_at_jst.localeCompare(b.target_at_jst)).map(row => row.predicted_count)]));
  return { day, cutoff: forecast.cutoff_jst, revision: forecast.models.chronos_small,
    forecast_sha256: forecast.content_sha256, annual_sites: Object.keys(forecast.annual_event?.offsets ?? {}).sort(),
    contexts, base };
}
