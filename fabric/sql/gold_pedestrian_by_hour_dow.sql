SELECT location_id, calendar_day_type, day_of_week_iso, hour_jst, is_core_observation_hour,
    avg(passing_count) AS average_passing_count,
    sum(passing_count) AS total_passing_count,
    count(passing_count) AS valid_sample_count,
    count(*) FILTER (WHERE passing_count IS NULL) AS missing_sample_count,
    count(*) FILTER (WHERE passing_count = 0) AS zero_sample_count,
    CASE WHEN count(DISTINCT data_classification) = 1 THEN min(data_classification)
        ELSE raise_error('Cannot aggregate pedestrian counts with mixed data classifications')
    END AS data_classification
FROM gold_pedestrian_hourly_with_weather
GROUP BY location_id, calendar_day_type, day_of_week_iso, hour_jst, is_core_observation_hour
