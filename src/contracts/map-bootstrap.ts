import type { ForecastResponse } from "./forecast.js";
import type {
  AnalyticsResult, Location, PedestrianCount, PedestrianDateSummary, TramNetwork, TransitHourResponse, WeatherHour,
} from "./models.js";

/** Initial map reads from one snapshot. Detail rows cover only the latest observed day. */
export interface MapBootstrap {
  locations: AnalyticsResult<Location>;
  dates: AnalyticsResult<PedestrianDateSummary>;
  network: AnalyticsResult<TramNetwork>;
  forecast: ForecastResponse;
  date: string;
  counts: AnalyticsResult<PedestrianCount>;
  weather: AnalyticsResult<WeatherHour>;
  departures: AnalyticsResult<TransitHourResponse>;
}
