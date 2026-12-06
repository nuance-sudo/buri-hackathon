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
SELECT camera_location_id, stop_location_id, distance_meters, distance_meters / 80.0 AS estimated_walk_minutes,
    row_number() OVER (PARTITION BY camera_location_id ORDER BY distance_meters, stop_location_id)
        AS distance_rank,
    data_classification
FROM pairs
