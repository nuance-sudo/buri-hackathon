/** Local preview of forecasts and their reconciled observations. Dates and hours use JST. */
export interface ForecastResponse {
  days: ForecastDay[];
}

export interface ForecastDay {
  day: string;
  primary: "chronos_mini" | "chronos_base";
  publishedAs?: string;
  recalculated?: boolean;
  replayUnavailable?: boolean;
  /** Hourly precipitation forecast in mm, indexed by JST hour. */
  rain?: (number | null)[];
  comparisonUnavailable?: boolean;
  models: ForecastModel[];
  sites: ForecastSite[];
}

export interface ForecastModel {
  id: string;
  label: string;
  issuedAt: string;
  version: string;
}

export interface ForecastSite {
  locationId: string;
  /** Null means awaiting observation. A null slot in a received series means missing. */
  observations: (number | null)[] | null;
  /** Each series has 24 entries indexed by hour. */
  predictions: Record<string, (number | null)[]>;
}
