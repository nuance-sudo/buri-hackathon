SELECT observed_date_jst, hour_jst,
    max(value) FILTER (WHERE metric_key = 'air_temperature_c' AND usable) AS air_temperature_c,
    max(value) FILTER (WHERE metric_key = 'precipitation_mm' AND usable) AS precipitation_mm,
    max(value) FILTER (WHERE metric_key = 'sunshine_hours' AND usable) AS sunshine_hours,
    bool_or(phenomenon_absent) FILTER (WHERE metric_key = 'precipitation_mm' AND usable)
        AS precipitation_phenomenon_absent
FROM (
    SELECT *, quality_flag IN ('normal', 'quasi_normal', 'no_phenomenon') AS usable
    FROM fact_weather_hourly
    WHERE is_primary_source AND source_id = :weather_source AND station_id = :weather_station
      AND ((metric_key = 'air_temperature_c' AND time_semantics = 'instant_at_hour_start')
        OR (metric_key IN ('precipitation_mm', 'sunshine_hours') AND time_semantics = 'accumulated_hour_slot'))
) weather
GROUP BY observed_date_jst, hour_jst;

SELECT p.location_id, p.observed_date_jst, p.hour_jst, p.observed_at_jst, p.passing_count,
    p.quality_flag, d.is_core_observation_hour, d.day_of_week_iso, d.calendar_day_type,
    d.day_of_week_ja, d.is_weekend, d.is_national_holiday, l.display_name, l.area_id, l.crs, l.longitude,
    l.latitude, l.coordinate_precision, w.air_temperature_c, w.precipitation_mm, w.sunshine_hours,
    w.precipitation_phenomenon_absent, :weather_station AS weather_station_id, :weather_source AS weather_source_id,
    p.data_classification, p.source_id, p.dataset_version, p.fetched_at_jst
FROM fact_pedestrian_hourly p
JOIN dim_location l ON l.location_id = p.location_id
JOIN dim_datetime_jst d ON d.observed_at_jst = p.observed_at_jst
LEFT JOIN toyama_primary_weather w ON w.observed_date_jst = p.observed_date_jst AND w.hour_jst = p.hour_jst
