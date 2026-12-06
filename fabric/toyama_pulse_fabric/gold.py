"""Stage 1 Gold calculations, independently implemented from the Spark SQL."""
import math
from collections import defaultdict
from datetime import date
from pathlib import Path

from .transform import pedigree
from .weather import USABLE

WEATHER_COLUMNS = {"air_temperature_c": "instant_at_hour_start",
                   "precipitation_mm": "accumulated_hour_slot", "sunshine_hours": "accumulated_hour_slot"}
HOUR_MART = "gold_pedestrian_hourly_with_weather"


def sql_template(name, directory=None):
    root = Path(directory) if directory else Path(__file__).resolve().parents[1] / "sql"
    return (root / f"{name}.sql").read_text(encoding="utf-8")


def primary_weather(rows, generation):
    weather = defaultdict(dict)
    for row in rows:
        metric = row["metric_key"]
        if (not row["is_primary_source"] or row["source_id"] != generation["primary_weather_source_id"]
            or row["station_id"] != generation["primary_weather_station_id"] or row["quality_flag"] not in USABLE
            or WEATHER_COLUMNS.get(metric) != row["time_semantics"]):
            continue
        metrics = weather[row["observed_date_jst"], row["hour_jst"]]
        metrics[metric] = row["value"]
        if metric == "precipitation_mm":
            metrics["precipitation_phenomenon_absent"] = row["phenomenon_absent"]
    return weather


def hourly_counts(rows, locations, clock, weather, generation):
    location_fields = ("display_name", "area_id", "crs", "longitude", "latitude", "coordinate_precision")
    clock_fields = ("is_core_observation_hour", "day_of_week_iso", "calendar_day_type",
                    "day_of_week_ja", "is_weekend", "is_national_holiday")
    for row in rows:
        location = locations.get(row["location_id"])
        calendar = clock.get(row["observed_at_jst"])
        if location is None or calendar is None:
            continue
        observations = weather.get((row["observed_date_jst"], row["hour_jst"]), {})
        yield dict(
            **{key: row[key] for key in ("location_id", "observed_date_jst", "hour_jst", "observed_at_jst",
                                         "passing_count", "quality_flag")},
            **{key: location[key] for key in location_fields},
            **{key: calendar[key] for key in clock_fields},
            **{key: observations.get(key) for key in (*WEATHER_COLUMNS, "precipitation_phenomenon_absent")},
            weather_station_id=generation["primary_weather_station_id"],
            weather_source_id=generation["primary_weather_source_id"], **pedigree(row),
        )


def sample_stats(values):
    valid = [value for value in values if value is not None]
    return dict(average_passing_count=sum(valid) / len(valid) if valid else None,
                total_passing_count=sum(valid) if valid else None,
                valid_sample_count=len(valid), missing_sample_count=len(values) - len(valid),
                zero_sample_count=valid.count(0))


def hourly_profile(rows):
    fields = ("location_id", "calendar_day_type", "day_of_week_iso", "hour_jst", "is_core_observation_hour")
    groups = defaultdict(list)
    for row in rows:
        groups[tuple(row[key] for key in fields)].append(row)
    for key, group in groups.items():
        classes = {row["data_classification"] for row in group}
        if len(classes) != 1:
            raise ValueError("Cannot aggregate pedestrian counts with mixed data classifications")
        yield dict(zip(fields, key), **sample_stats([row["passing_count"] for row in group]),
                   data_classification=classes.pop())


def haversine(camera, stop):
    dlat = math.radians(stop["latitude"] - camera["latitude"])
    dlon = math.radians(stop["longitude"] - camera["longitude"])
    a = (math.sin(dlat / 2)**2 + math.cos(math.radians(camera["latitude"]))
         * math.cos(math.radians(stop["latitude"])) * math.sin(dlon / 2)**2)
    return 2 * 6371008.8 * math.asin(math.sqrt(min(1.0, a)))


def tram_access(locations):
    stops = [row for row in locations if row["location_type"] == "tram_stop"]
    for camera in (row for row in locations if row["location_type"] == "camera"):
        pairs = sorted(((haversine(camera, stop), stop["location_id"], stop) for stop in stops),
                       key=lambda pair: pair[:2])
        for rank, (distance, stop_id, stop) in enumerate(pairs, 1):
            synthetic = camera["data_classification"] == stop["data_classification"] == "synthetic_fixture"
            yield dict(camera_location_id=camera["location_id"], stop_location_id=stop_id,
                       distance_meters=distance, estimated_walk_minutes=distance / 80.0, distance_rank=rank,
                       data_classification="synthetic_fixture" if synthetic else "estimated")


def seconds(clock):
    hour, minute, second = map(int, clock.split(":"))
    return hour * 3600 + minute * 60 + second


def ripple(sessions, events, clock, pedestrian, weather, note):
    classification = {event["event_id"]: event["data_classification"] for event in events}
    hours = defaultdict(list)
    for row in clock:
        hours[row["date_jst"]].append(row["hour_jst"])
    counts = {(row["location_id"], row["observed_date_jst"], row["hour_jst"]): row["passing_count"]
              for row in pedestrian}
    for session in sessions:
        event_id, day, baseline = (session[key] for key in ("event_id", "session_date_jst", "baseline_date_jst"))
        if baseline is None or date.fromisoformat(day).weekday() != date.fromisoformat(baseline).weekday():
            continue
        low, high = (seconds(session[key]) for key in ("comparison_window_start_jst", "comparison_window_end_jst"))
        camera = session["comparison_camera_id"]
        for hour in hours[day]:
            if hour * 3600 < low or (hour + 1) * 3600 > high:
                continue
            observed, base = counts.get((camera, day, hour)), counts.get((camera, baseline, hour))
            valid = observed is not None and base is not None
            delta = observed - base if valid else None
            ew, bw = weather.get((day, hour), {}), weather.get((baseline, hour), {})
            ep, bp = ew.get("precipitation_mm"), bw.get("precipitation_mm")
            matched = None
            if ep is not None and bp is not None:
                absent = "precipitation_phenomenon_absent"
                matched = (ep, ew.get(absent)) == (bp, bw.get(absent))
            yield dict(event_id=event_id, event_date_jst=day, baseline_date_jst=baseline, location_id=camera,
                       hour_jst=hour, observed_count=observed, baseline_count=base, delta_count=delta,
                       delta_rate=delta / base if valid and base else None, weather_matched=matched,
                       event_precip_mm=ep, baseline_precip_mm=bp, valid_hour_slot=valid, causal_disclaimer=note,
                       data_classification="synthetic_fixture" if classification[event_id] == "synthetic_fixture" else "observed")


def aggregate(rows, generation, contracts):
    locations = {row["location_id"]: row for row in rows["dim_location"]}
    calendar = {row["observed_at_jst"]: row for row in rows["dim_datetime_jst"]}
    weather = primary_weather(rows["fact_weather_hourly"], generation)
    pedestrian = rows["fact_pedestrian_hourly"]
    hourly = list(hourly_counts(pedestrian, locations, calendar, weather, generation))
    return {
        HOUR_MART: hourly,
        "gold_pedestrian_by_hour_dow": list(hourly_profile(hourly)),
        "gold_location_tram_access": list(tram_access(rows["dim_location"])),
        "gold_ripple_event_comparison": list(ripple(
            rows["dim_event_session"], rows["dim_event"], rows["dim_datetime_jst"], pedestrian, weather, contracts.notes[2],
        )),
    }
