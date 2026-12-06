"""Analytical definitions for the four Gold marts."""
from toyama_pulse.contracts.constants import RIPPLE_NOTE
from .normalization import USABLE_WEATHER


def populate_marts(db, primary_source_id, station_id):
    usable = ", ".join(f"'{flag}'" for flag in sorted(USABLE_WEATHER))
    db.execute(f"""
        CREATE TEMP TABLE primary_weather AS
        SELECT observed_date_jst, hour_jst,
            max(value) FILTER (WHERE metric_key = 'air_temperature_c' AND usable) AS air_temperature_c,
            max(value) FILTER (WHERE metric_key = 'precipitation_mm' AND usable) AS precipitation_mm,
            max(value) FILTER (WHERE metric_key = 'sunshine_hours' AND usable) AS sunshine_hours,
            bool_or(phenomenon_absent) FILTER (WHERE metric_key = 'precipitation_mm' AND usable)
                AS precipitation_phenomenon_absent
        FROM (
            SELECT *, quality_flag IN ({usable}) AS usable
            FROM fact_weather_hourly
            WHERE is_primary_source AND source_id = ? AND station_id = ?
              AND ((metric_key = 'air_temperature_c' AND time_semantics = 'instant_at_hour_start')
                OR (metric_key IN ('precipitation_mm', 'sunshine_hours') AND time_semantics = 'accumulated_hour_slot'))
        )
        GROUP BY observed_date_jst, hour_jst
    """, [primary_source_id, station_id])
    db.execute("""
        INSERT INTO gold_pedestrian_hourly_with_weather BY NAME
        SELECT p.location_id, p.observed_date_jst, p.hour_jst, p.observed_at_jst, p.passing_count,
            p.quality_flag, d.is_core_observation_hour, d.day_of_week_iso, d.calendar_day_type,
            d.day_of_week_ja, d.is_weekend, d.is_national_holiday, l.display_name, l.area_id, l.crs, l.longitude,
            l.latitude, l.coordinate_precision, w.air_temperature_c, w.precipitation_mm, w.sunshine_hours,
            w.precipitation_phenomenon_absent, ? AS weather_station_id, ? AS weather_source_id,
            p.data_classification, p.source_id, p.dataset_version, p.fetched_at_jst
        FROM fact_pedestrian_hourly p
        JOIN dim_location l USING (location_id)
        JOIN dim_datetime_jst d USING (observed_at_jst)
        LEFT JOIN primary_weather w ON w.observed_date_jst = p.observed_date_jst AND w.hour_jst = p.hour_jst
    """, [station_id, primary_source_id])
    db.execute("""
        INSERT INTO gold_pedestrian_by_hour_dow BY NAME
        SELECT location_id, calendar_day_type, day_of_week_iso, hour_jst, is_core_observation_hour,
            avg(passing_count) AS average_passing_count, sum(passing_count) AS total_passing_count,
            count(passing_count) AS valid_sample_count,
            count(*) FILTER (WHERE passing_count IS NULL) AS missing_sample_count,
            count(*) FILTER (WHERE passing_count = 0) AS zero_sample_count,
            CASE WHEN count(DISTINCT data_classification) = 1 THEN min(data_classification)
                ELSE error('Cannot aggregate pedestrian counts with mixed data classifications')
            END AS data_classification
        FROM gold_pedestrian_hourly_with_weather
        GROUP BY location_id, calendar_day_type, day_of_week_iso, hour_jst, is_core_observation_hour
    """)
    db.execute("""
        INSERT INTO gold_location_tram_access BY NAME
        WITH pairs AS (
            SELECT c.location_id AS camera_location_id, s.location_id AS stop_location_id,
                2 * 6371008.8 * asin(sqrt(least(1.0,
                    pow(sin(radians(s.latitude - c.latitude) / 2), 2)
                    + cos(radians(c.latitude)) * cos(radians(s.latitude))
                    * pow(sin(radians(s.longitude - c.longitude) / 2), 2)
                ))) AS distance_meters,
                CASE WHEN c.data_classification = 'synthetic_fixture' AND s.data_classification = 'synthetic_fixture'
                     THEN 'synthetic_fixture' ELSE 'estimated' END AS data_classification
            FROM dim_location c CROSS JOIN dim_location s
            WHERE c.location_type = 'camera' AND s.location_type = 'tram_stop'
        )
        SELECT *, distance_meters / 80 AS estimated_walk_minutes,
            row_number() OVER (PARTITION BY camera_location_id ORDER BY distance_meters, stop_location_id)
                AS distance_rank
        FROM pairs
    """)
    db.execute("""
        INSERT INTO gold_ripple_event_comparison BY NAME
        WITH slots AS (
            SELECT e.event_id, s.session_date_jst AS event_date_jst, s.baseline_date_jst,
                s.comparison_camera_id AS location_id, d.hour_jst, e.data_classification
            FROM dim_event_session s JOIN dim_event e USING (event_id)
            JOIN dim_datetime_jst d ON d.date_jst = s.session_date_jst
            WHERE dayofweek(s.session_date_jst) = dayofweek(s.baseline_date_jst)
              AND d.hour_jst * 3600 >= epoch(CAST(s.comparison_window_start_jst AS TIME))
              AND (d.hour_jst + 1) * 3600 <= epoch(CAST(s.comparison_window_end_jst AS TIME))
        )
        SELECT s.event_id, s.event_date_jst, s.baseline_date_jst, s.location_id, s.hour_jst,
            p.passing_count AS observed_count, b.passing_count AS baseline_count,
            p.passing_count - b.passing_count AS delta_count,
            (p.passing_count - b.passing_count) / nullif(b.passing_count, 0) AS delta_rate,
            CASE WHEN ew.precipitation_mm IS NOT NULL AND bw.precipitation_mm IS NOT NULL THEN
                ew.precipitation_mm = bw.precipitation_mm
                  AND ew.precipitation_phenomenon_absent IS NOT DISTINCT FROM bw.precipitation_phenomenon_absent
            END AS weather_matched,
            ew.precipitation_mm AS event_precip_mm, bw.precipitation_mm AS baseline_precip_mm,
            p.passing_count IS NOT NULL AND b.passing_count IS NOT NULL AS valid_hour_slot,
            ? AS causal_disclaimer,
            CASE WHEN s.data_classification = 'synthetic_fixture' THEN 'synthetic_fixture'
                ELSE 'observed' END AS data_classification
        FROM slots s
        LEFT JOIN fact_pedestrian_hourly p ON (p.location_id, p.observed_date_jst, p.hour_jst) =
            (s.location_id, s.event_date_jst, s.hour_jst)
        LEFT JOIN fact_pedestrian_hourly b ON (b.location_id, b.observed_date_jst, b.hour_jst) =
            (s.location_id, s.baseline_date_jst, s.hour_jst)
        LEFT JOIN primary_weather ew ON (ew.observed_date_jst, ew.hour_jst) = (s.event_date_jst, s.hour_jst)
        LEFT JOIN primary_weather bw ON (bw.observed_date_jst, bw.hour_jst) = (s.baseline_date_jst, s.hour_jst)
    """, [RIPPLE_NOTE])
