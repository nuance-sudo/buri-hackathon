import { RIPPLE_NOTE } from "../contracts/constants.js";
import { USABLE_WEATHER } from "../adapters/normalization.js";
import { sqlString as sql } from "../adapters/storage.js";

/**
 * Pure SELECT statements for the four Gold tables, keyed by table name in dependency order.
 * Each statement reads only the eight Silver tables (and earlier Gold tables) and uses syntax
 * shared by Athena engine 3 and DuckDB. Outer projections follow the TABLES column order and types.
 */
export function goldQueries(sourceId: string, stationId: string): Record<string, string> {
  const usable = [...USABLE_WEATHER].sort().map(sql).join(", ");
  const source = sql(sourceId);
  const station = sql(stationId);

  const primaryWeather = `primary_weather AS (
    SELECT observed_date_jst, hour_jst,
      max(value) FILTER (WHERE metric_key = 'air_temperature_c' AND usable) AS air_temperature_c,
      max(value) FILTER (WHERE metric_key = 'precipitation_mm' AND usable) AS precipitation_mm,
      max(value) FILTER (WHERE metric_key = 'sunshine_hours' AND usable) AS sunshine_hours,
      bool_or(phenomenon_absent) FILTER (WHERE metric_key = 'precipitation_mm' AND usable)
        AS precipitation_phenomenon_absent
    FROM (
      SELECT observed_date_jst, hour_jst, metric_key, value, phenomenon_absent,
        quality_flag IN (${usable}) AS usable
      FROM fact_weather_hourly
      WHERE is_primary_source AND source_id = ${source} AND station_id = ${station}
        AND ((metric_key = 'air_temperature_c' AND time_semantics = 'instant_at_hour_start')
          OR (metric_key IN ('precipitation_mm', 'sunshine_hours') AND time_semantics = 'accumulated_hour_slot'))
    ) w
    GROUP BY observed_date_jst, hour_jst
  )`;

  const hourlyWithWeather = `WITH ${primaryWeather}
SELECT
  p.location_id AS location_id,
  p.observed_date_jst AS observed_date_jst,
  CAST(p.hour_jst AS integer) AS hour_jst,
  p.observed_at_jst AS observed_at_jst,
  CAST(p.passing_count AS bigint) AS passing_count,
  p.quality_flag AS quality_flag,
  d.is_core_observation_hour AS is_core_observation_hour,
  CAST(d.day_of_week_iso AS integer) AS day_of_week_iso,
  d.calendar_day_type AS calendar_day_type,
  d.day_of_week_ja AS day_of_week_ja,
  d.is_weekend AS is_weekend,
  d.is_national_holiday AS is_national_holiday,
  l.display_name AS display_name,
  l.area_id AS area_id,
  l.crs AS crs,
  CAST(l.longitude AS double) AS longitude,
  CAST(l.latitude AS double) AS latitude,
  l.coordinate_precision AS coordinate_precision,
  CAST(w.air_temperature_c AS double) AS air_temperature_c,
  CAST(w.precipitation_mm AS double) AS precipitation_mm,
  CAST(w.sunshine_hours AS double) AS sunshine_hours,
  w.precipitation_phenomenon_absent AS precipitation_phenomenon_absent,
  ${station} AS weather_station_id,
  ${source} AS weather_source_id,
  p.data_classification AS data_classification,
  p.source_id AS source_id,
  p.dataset_version AS dataset_version,
  p.fetched_at_jst AS fetched_at_jst
FROM fact_pedestrian_hourly p
JOIN dim_location l ON l.location_id = p.location_id
JOIN dim_datetime_jst d ON d.observed_at_jst = p.observed_at_jst
LEFT JOIN primary_weather w ON w.observed_date_jst = p.observed_date_jst AND w.hour_jst = p.hour_jst`;

  // Mixed classifications yield NULL and fail the required-column check before publication.
  const byHourDow = `SELECT
  location_id,
  calendar_day_type,
  CAST(day_of_week_iso AS integer) AS day_of_week_iso,
  CAST(hour_jst AS integer) AS hour_jst,
  is_core_observation_hour,
  CAST(avg(passing_count) AS double) AS average_passing_count,
  CAST(sum(passing_count) AS bigint) AS total_passing_count,
  CAST(count(passing_count) AS bigint) AS valid_sample_count,
  CAST(count(*) FILTER (WHERE passing_count IS NULL) AS bigint) AS missing_sample_count,
  CAST(count(*) FILTER (WHERE passing_count = 0) AS bigint) AS zero_sample_count,
  CASE WHEN count(DISTINCT data_classification) = 1 THEN min(data_classification)
  END AS data_classification
FROM gold_pedestrian_hourly_with_weather
GROUP BY location_id, calendar_day_type, day_of_week_iso, hour_jst, is_core_observation_hour`;

  const tramAccess = `WITH arcs AS (
  SELECT c.location_id AS camera_location_id, s.location_id AS stop_location_id,
      power(sin(radians(s.latitude - c.latitude) / 2), 2)
      + cos(radians(c.latitude)) * cos(radians(s.latitude))
      * power(sin(radians(s.longitude - c.longitude) / 2), 2)
      AS haversine,
    CASE WHEN c.data_classification = 'synthetic_fixture' AND s.data_classification = 'synthetic_fixture'
      THEN 'synthetic_fixture' ELSE 'estimated' END AS data_classification
  FROM dim_location c CROSS JOIN dim_location s
  WHERE c.location_type = 'camera' AND s.location_type = 'tram_stop'
), pairs AS (
  SELECT camera_location_id, stop_location_id, data_classification,
    2 * 6371008.8e0 * asin(sqrt(CASE WHEN haversine > 1 THEN 1e0 ELSE haversine END)) AS distance_meters
  FROM arcs
)
SELECT
  camera_location_id,
  stop_location_id,
  CAST(distance_meters AS double) AS distance_meters,
  CAST(distance_meters AS double) / CAST(80 AS double) AS estimated_walk_minutes,
  CAST(row_number() OVER (PARTITION BY camera_location_id ORDER BY distance_meters, stop_location_id) AS integer)
    AS distance_rank,
  data_classification
FROM pairs`;

  // The contract stores local times as zero-padded HH:MM:SS.
  const seconds = (column: string) => `CAST(substr(s.${column}, 1, 2) AS integer) * 3600
      + CAST(substr(s.${column}, 4, 2) AS integer) * 60 + CAST(substr(s.${column}, 7, 2) AS integer)`;
  const rippleComparison = `WITH ${primaryWeather},
slots AS (
  SELECT e.event_id AS event_id, s.session_date_jst AS event_date_jst, s.baseline_date_jst AS baseline_date_jst,
    s.comparison_camera_id AS location_id, d.hour_jst AS hour_jst, e.data_classification AS data_classification
  FROM dim_event_session s
  JOIN dim_event e ON e.event_id = s.event_id
  JOIN dim_datetime_jst d ON d.date_jst = s.session_date_jst
  JOIN dim_datetime_jst bd ON bd.date_jst = s.baseline_date_jst AND bd.hour_jst = d.hour_jst
  WHERE d.day_of_week_iso = bd.day_of_week_iso
    AND d.hour_jst * 3600 >= ${seconds("comparison_window_start_jst")}
    AND (d.hour_jst + 1) * 3600 <= ${seconds("comparison_window_end_jst")}
),
joined AS (
  SELECT s.event_id, s.event_date_jst, s.baseline_date_jst, s.location_id, s.hour_jst,
    p.passing_count AS observed_count, b.passing_count AS baseline_count,
    ew.precipitation_mm AS event_precip_mm, bw.precipitation_mm AS baseline_precip_mm,
    ew.precipitation_phenomenon_absent AS event_absent, bw.precipitation_phenomenon_absent AS baseline_absent,
    s.data_classification
  FROM slots s
  LEFT JOIN fact_pedestrian_hourly p ON p.location_id = s.location_id
    AND p.observed_date_jst = s.event_date_jst AND p.hour_jst = s.hour_jst
  LEFT JOIN fact_pedestrian_hourly b ON b.location_id = s.location_id
    AND b.observed_date_jst = s.baseline_date_jst AND b.hour_jst = s.hour_jst
  LEFT JOIN primary_weather ew ON ew.observed_date_jst = s.event_date_jst AND ew.hour_jst = s.hour_jst
  LEFT JOIN primary_weather bw ON bw.observed_date_jst = s.baseline_date_jst AND bw.hour_jst = s.hour_jst
)
SELECT
  event_id,
  event_date_jst,
  baseline_date_jst,
  location_id,
  CAST(hour_jst AS integer) AS hour_jst,
  CAST(observed_count AS bigint) AS observed_count,
  CAST(baseline_count AS bigint) AS baseline_count,
  CAST(observed_count - baseline_count AS bigint) AS delta_count,
  CAST(observed_count - baseline_count AS double) / nullif(CAST(baseline_count AS double), 0e0) AS delta_rate,
  CASE WHEN event_precip_mm IS NOT NULL AND baseline_precip_mm IS NOT NULL THEN
    event_precip_mm = baseline_precip_mm AND event_absent IS NOT DISTINCT FROM baseline_absent
  END AS weather_matched,
  CAST(event_precip_mm AS double) AS event_precip_mm,
  CAST(baseline_precip_mm AS double) AS baseline_precip_mm,
  (observed_count IS NOT NULL AND baseline_count IS NOT NULL) AS valid_hour_slot,
  ${sql(RIPPLE_NOTE)} AS causal_disclaimer,
  CASE WHEN data_classification = 'synthetic_fixture' THEN 'synthetic_fixture' ELSE 'observed' END
    AS data_classification
FROM joined`;

  return {
    gold_pedestrian_hourly_with_weather: hourlyWithWeather,
    gold_pedestrian_by_hour_dow: byHourDow,
    gold_location_tram_access: tramAccess,
    gold_ripple_event_comparison: rippleComparison,
  };
}
