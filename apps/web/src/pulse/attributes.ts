import { useMemo, useState } from "react";
import type { AnalyticsResult, Location, PedestrianCount } from "../../../../src/contracts/models.js";
import { compareAttributes, comparisonDates, type Dimension } from "../../../../src/passages/attributes.js";
import { useApi } from "../api/client.js";

const palettes = {
  age: ["#a5d7ff", "#61e7d5", "#aee57e", "#ffce65", "#ff9976", "#f78ec7", "#bf9bff", "#8dacf9"],
  sex: ["#61e7d5", "#ffce65"],
};

export function useAttributes(site: Location | undefined, date: string, hour: number, enabled: boolean,
                              snapshot?: { version?: string }) {
  const [dimension, setDimension] = useState<Dimension>("age");
  const [duration, setDuration] = useState(1);
  const end = Math.min(24, hour + duration);
  const rows = useApi<AnalyticsResult<PedestrianCount>>("pedestrian-counts", {
    locationId: site?.locationId, dateFrom: date < "0000-01-29" ? "0000-01-01" : comparisonDates(date)[3], dateTo: date,
  }, enabled && !!site, snapshot);
  const report = useMemo(() => site && rows?.result && compareAttributes(rows.result.items, site.locationId,
    date, hour, end, dimension, site.supportsAttributes), [site, date, rows, hour, end, dimension]);
  return { rows, report, date, dimension, setDimension, end, setDuration, colors: palettes[dimension] };
}

export type Attributes = ReturnType<typeof useAttributes>;
