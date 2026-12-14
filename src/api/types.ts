import type { ForecastResponse } from "../contracts/forecast.js";
import type { AnalyticsRepository } from "../adapters/ports.js";
import type { CRS, TIMEZONE } from "../contracts/constants.js";

export type SourceMode = "local-duckdb" | "local-delivery" | "s3";

export interface HealthResponse {
  status: "ok";
  snapshotVersion: string;
  sourceMode: SourceMode;
  timezone: typeof TIMEZONE;
  crs: typeof CRS;
}

export interface AnalyticsRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  requestId?: string;
}

export interface AnalyticsResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

export interface RepositoryProvider {
  getRepository(): Promise<{ version: string; repository: AnalyticsRepository }>;
}

export interface AnalyticsService {
  provider: RepositoryProvider;
  getForecast?: () => Promise<ForecastResponse>;
  sourceMode: SourceMode;
  allowedOrigin?: string;
  logError?: (error: unknown, requestId?: string) => void;
}
