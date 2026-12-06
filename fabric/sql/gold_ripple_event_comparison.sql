WITH sessions AS (
    SELECT *,
        cast(substr(comparison_window_start_jst, 1, 2) AS int) * 3600
            + cast(substr(comparison_window_start_jst, 4, 2) AS int) * 60
            + cast(substr(comparison_window_start_jst, 7, 2) AS int) AS window_start,
        cast(substr(comparison_window_end_jst, 1, 2) AS int) * 3600
            + cast(substr(comparison_window_end_jst, 4, 2) AS int) * 60
            + cast(substr(comparison_window_end_jst, 7, 2) AS int) AS window_end
    FROM dim_event_session
), slots AS (
    SELECT e.event_id, s.session_date_jst AS event_date_jst, s.baseline_date_jst,
        s.comparison_camera_id AS location_id, d.hour_jst, e.data_classification
    FROM sessions s JOIN dim_event e ON e.event_id = s.event_id
    JOIN dim_datetime_jst d ON d.date_jst = s.session_date_jst
    WHERE dayofweek(s.session_date_jst) = dayofweek(s.baseline_date_jst)
      AND d.hour_jst * 3600 >= s.window_start AND (d.hour_jst + 1) * 3600 <= s.window_end
)
SELECT s.event_id, s.event_date_jst, s.baseline_date_jst, s.location_id, s.hour_jst,
    p.passing_count AS observed_count, b.passing_count AS baseline_count,
    p.passing_count - b.passing_count AS delta_count,
    (p.passing_count - b.passing_count) / nullif(b.passing_count, 0) AS delta_rate,
    CASE WHEN ew.precipitation_mm IS NOT NULL AND bw.precipitation_mm IS NOT NULL THEN
        ew.precipitation_mm = bw.precipitation_mm
          AND (ew.precipitation_phenomenon_absent <=> bw.precipitation_phenomenon_absent)
    END AS weather_matched,
    ew.precipitation_mm AS event_precip_mm, bw.precipitation_mm AS baseline_precip_mm,
    p.passing_count IS NOT NULL AND b.passing_count IS NOT NULL AS valid_hour_slot,
    :ripple_note AS causal_disclaimer,
    CASE WHEN s.data_classification = 'synthetic_fixture' THEN 'synthetic_fixture'
         ELSE 'observed' END AS data_classification
FROM slots s
LEFT JOIN fact_pedestrian_hourly p ON p.location_id = s.location_id
    AND p.observed_date_jst = s.event_date_jst AND p.hour_jst = s.hour_jst
LEFT JOIN fact_pedestrian_hourly b ON b.location_id = s.location_id
    AND b.observed_date_jst = s.baseline_date_jst AND b.hour_jst = s.hour_jst
LEFT JOIN toyama_primary_weather ew ON ew.observed_date_jst = s.event_date_jst AND ew.hour_jst = s.hour_jst
LEFT JOIN toyama_primary_weather bw ON bw.observed_date_jst = s.baseline_date_jst AND bw.hour_jst = s.hour_jst
