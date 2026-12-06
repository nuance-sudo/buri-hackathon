"""Independent normalization of versioned Bronze inputs."""
import csv
import io
import json
import math
import re
import unicodedata
from datetime import date
from itertools import chain

from .ingest import INVENTORY_NOTE, digest

HOURS = range(24)
SOURCE_FIELDS = ("source_id", "dataset_version", "fetched_at_jst", "data_classification")


def csv_rows(data, encoding="utf-8-sig"):
    return list(csv.reader(io.StringIO(data.decode(encoding), newline=""), strict=True))


def csv_records(data):
    header, *body = csv_rows(data)
    if not header or len(header) != len(set(header)):
        raise ValueError("Invalid CSV header")
    return [dict(zip(header, row, strict=True)) for row in body if row]


def parse_date(value):
    if not re.fullmatch(r"[0-9]{4}-?[0-9]{2}-?[0-9]{2}", value):
        raise ValueError(f"Invalid calendar date: {value}")
    return date.fromisoformat(value).isoformat()


def integer(value):
    if not re.fullmatch(r"[+-]?[0-9]+", value.strip()) or abs(int(value)) >= 2**53:
        raise ValueError(f"Invalid integer: {value}")
    return int(value)


def decimal(value):
    if not re.fullmatch(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?", value.strip()):
        raise ValueError(f"Invalid decimal: {value}")
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f"Non-finite decimal: {value}")
    return result


def local_time(value):
    if value is None:
        return None
    parts = list(map(integer, value.split(":")))
    if len(parts) == 2:
        parts.append(0)
    if len(parts) != 3 or any(not 0 <= part < limit for part, limit in zip(parts, (24, 60, 60))):
        raise ValueError(f"Invalid local time: {value}")
    return ":".join(f"{part:02d}" for part in parts)


def hour_start(day, hour):
    return f"{day}T{hour:02d}:00:00+09:00"


def pedigree(source):
    return {name: source[name] for name in SOURCE_FIELDS}


def provenance_rows(batch):
    inventory = {source: {} for source in batch.index["sources"]}
    timestamps = {}
    for row in batch.index["receipts"]:
        source = row["source_id"]
        inventory[source][row["object_path"]] = row["content_sha256"]
        timestamps.setdefault(source, []).append(row["fetched_at_jst"])
    result = {}
    for source, info in batch.index["sources"].items():
        files = inventory[source]
        serialized = json.dumps(sorted(files.items()), ensure_ascii=False)
        result[source] = dict(
            info, source_id=source, content_sha256=digest(serialized.encode()), notes=INVENTORY_NOTE,
            fetched_at_jst=info.get("fetched_at_jst") or max(timestamps.get(source, []), default=""),
        )
        result[source].setdefault("license_note", "Anonymous synthetic test data")
        result[source].setdefault("attribution_text", info["source_name"])
        if not result[source]["fetched_at_jst"]:
            # A source configured without any requested object contributes no rows.
            del result[source]
    return result


def pedestrian_rows(data, day, location, source, contracts):
    counts = [{} for _ in HOURS]
    notices = []
    quality = "missing_source_file"
    all_zero = False
    if data is not None:
        _, header, *body = csv_rows(data, "cp932")
        if len(header) != 26 or header[:2] != ["時間", ""] or any(
            local_time(header[hour + 2]) != f"{hour:02d}:00:00" for hour in HOURS
        ):
            raise ValueError(f"Expected 24 ordered JST hours for {day}")
        section = ""
        seen = set()
        for row in body:
            if not any(row):
                continue
            group = row[0]
            if group.startswith("【お知らせ】") or (group and not any(row[1:])):
                notices.append(group)
                continue
            _, label, *cells = row
            section = group.strip() or section
            metric = contracts.labels.get((section, unicodedata.normalize("NFKC", label).strip()))
            if not metric or len(cells) != 24 or metric in seen:
                raise ValueError(f"Invalid pedestrian metric row {section}/{label}")
            seen.add(metric)
            for hour, cell in enumerate(cells):
                value = integer(cell) if cell.strip() else None
                if value is not None and value < 0:
                    raise ValueError(f"Negative {metric} at {day} {hour}:00")
                counts[hour][metric] = value
        if "passing_count" not in seen:
            raise ValueError(f"Missing passing_count metric for {day}")
        all_zero = all(row["passing_count"] == 0 for row in counts)
        quality = "device_outage_notice" if notices else "all_zero_unannotated" if all_zero else "ok"

    metrics = list(contracts.labels.values())
    suppress = set(metrics) if notices and all_zero else set()
    if notices or not location["supports_attributes"]:
        suppress |= {name for name in metrics if name in ("male_count", "female_count") or name.startswith("age_")}
    return [
        dict(location_id=location["location_id"], observed_date_jst=day, hour_jst=hour,
             observed_at_jst=hour_start(day, hour),
             **{name: None if name in suppress else counts[hour].get(name) for name in metrics},
             is_core_observation_hour=hour in contracts.core_hours, quality_flag=quality,
             notice_text="\n".join(notices) or None, **pedigree(source))
        for hour in HOURS
    ]


def location_rows(batch, sources, feeds, contracts, synthetic):
    raw = batch.json("locations", "locations.json")
    if synthetic:
        return [dict(row, **pedigree(sources["locations"])) for row in raw]
    columns = contracts.tables["dim_location"].schema["properties"]
    cameras = [dict(row, coordinate_precision=row["coordinatePrecision"],
                    coordinate_basis_note=row["coordinateBasisNote"])
               for row in raw["cameras"]]
    rows = [dict(row, **pedigree(sources["locations"])) for row in cameras]
    seen = set()
    for feed in feeds:
        for stop in feed.stops:
            stop_id = stop["stop_id"]
            if stop_id in seen:
                continue
            seen.add(stop_id)
            rows.append(place(stop_id, "tram_stop", stop["stop_name"], stop["stop_lon"], stop["stop_lat"],
                              "gtfs_stop_official", f"GTFS stops.txt ({feed.uid})", feed.source, contracts.crs))
    for event in batch.json("events", "events.json")["events"]:
        venue = event["venue"]
        rows.append(place(venue_id(event), "event_venue", venue["name"], venue["longitude"], venue["latitude"],
                          venue["coordinatePrecision"], venue["note"], sources["event-venues"], contracts.crs))
    return [{key: row[key] for key in columns} for row in rows]


def place(identity, kind, name, lon, lat, precision, note, source, crs):
    return dict(location_id=identity, location_type=kind, display_name=name, area_id="toyama",
                longitude=decimal(str(lon)), latitude=decimal(str(lat)), crs=crs,
                coordinate_precision=precision, coordinate_basis_note=note,
                camera_count=None, schema_variant=None, supports_attributes=None, direction_breakdown_type=None,
                **pedigree(source))


def venue_id(event):
    return f"{event['event_id']}_VENUE"


def real_event_input(master):
    for event in master["events"]:
        candidates = {}
        for baseline in event.get("baselineCandidates", []):
            day = baseline["eventDateJst"]
            if day in candidates:
                raise ValueError(f"Multiple baseline candidates for {event['event_id']} on {day}")
            candidates[day] = dict(baselineDateJst=baseline["dateJst"], comparisonCameraId=baseline["cameraId"],
                                   comparisonWindowStartJst=baseline["windowStartJst"],
                                   comparisonWindowEndJst=baseline["windowEndJst"])
        yield dict(event_id=event["event_id"], event_name=event["name"], time_precision=event["timePrecision"],
                   venue_location_id=venue_id(event), nearby_camera_ids=event["nearbyCameraIds"],
                   source_url=event["sourceUrl"], notes=event["note"],
                   sessions=[dict(session, **candidates.get(session["dateJst"], {})) for session in event["sessions"]])


def event_rows(entries, source):
    events, sessions = [], []
    identity = pedigree(source)
    identity["source_fetched_at_jst"] = identity.pop("fetched_at_jst")
    times = dict(exact_datetime=(True, True), multi_day_per_day_hours=(True, True),
                 start_time_only=(True, False), date_only=(False, False))
    for entry in entries:
        raw_sessions = entry["sessions"]
        precision, event_id = entry["time_precision"], entry["event_id"]
        if precision not in times:
            raise ValueError(f"Unknown event precision: {precision}")
        if not raw_sessions or (len(raw_sessions) > 1) != (precision == "multi_day_per_day_hours"):
            raise ValueError(f"Unexpected session count for {event_id}")
        events.append(dict({key: value for key, value in entry.items() if key != "sessions"}, **identity))
        for session in raw_sessions:
            day = parse_date(session["dateJst"])
            start, end = (local_time(session.get(key)) for key in ("startTimeJst", "endTimeJst"))
            if (start is not None, end is not None) != times[precision] or (start and end and start >= end):
                raise ValueError(f"Invalid session time for {event_id} on {day}")
            baseline = parse_date(session["baselineDateJst"]) if session.get("baselineDateJst") else None
            low, high = (local_time(session.get(key)) for key in ("comparisonWindowStartJst", "comparisonWindowEndJst"))
            camera = session.get("comparisonCameraId")
            if baseline and not (camera and start and end and low and high and start <= low < high <= end):
                raise ValueError(f"Invalid comparison window for {event_id} on {day}")
            sessions.append(dict(event_id=event_id, session_date_jst=day, start_time_jst=start, end_time_jst=end,
                                 time_precision=precision, baseline_date_jst=baseline, comparison_camera_id=camera,
                                 comparison_window_start_jst=low, comparison_window_end_jst=high))
    return events, sessions


def datetime_rows(days, holidays, core_hours):
    for day in sorted(days):
        dow = date.fromisoformat(day).isoweekday()
        weekend, holiday = dow >= 6, day in holidays
        for hour in HOURS:
            yield dict(observed_at_jst=hour_start(day, hour), date_jst=day, hour_jst=hour,
                       day_of_week_iso=dow, day_of_week_ja="月火水木金土日"[dow - 1], is_weekend=weekend,
                       is_national_holiday=holiday, calendar_day_type="weekend_holiday" if weekend or holiday else "weekday",
                       is_core_observation_hour=hour in core_hours)


def transform(batch, contracts):
    from .transit import read_feeds, transit_hours
    from .weather import weather_rows

    sources = provenance_rows(batch)
    synthetic = batch.index["source_format"] == "anonymous-text-fixture"
    calendar = batch.json("clock", "calendar.json")
    days = sorted(set(map(parse_date, calendar["dates"])))
    feeds = list(read_feeds(batch, sources))
    latest = sorted(sorted(feeds, key=lambda feed: feed.uid), key=lambda feed: feed.start, reverse=True)
    locations = location_rows(batch, sources, latest, contracts, synthetic)
    by_id = {row["location_id"]: row for row in locations}
    stops = {key: row for key, row in by_id.items() if row["location_type"] == "tram_stop"}
    if synthetic:
        for feed in feeds:
            for stop in feed.stops:
                row = stops[stop["stop_id"]]
                if (row["longitude"], row["latitude"]) != (decimal(stop["stop_lon"]), decimal(stop["stop_lat"])):
                    raise ValueError(f"Inconsistent fixture coordinates for {stop['stop_id']} in {feed.uid}")
    pedestrian = [
        row for receipt in batch.index["pedestrian"]
        for row in pedestrian_rows(batch.read("passages", receipt["path"]), parse_date(receipt["date_jst"]),
                                   by_id[receipt["location_id"]], sources["passages"], contracts)
    ]
    weather = list(weather_rows(batch, sources))
    entries = batch.json("events", "events.json")
    events, sessions = event_rows(entries if synthetic else real_event_input(entries), sources["events"])
    date_days = set(days)
    date_days.update(row["observed_date_jst"] for row in chain(pedestrian, weather))
    date_days.update(row[key] for row in sessions for key in ("session_date_jst", "baseline_date_jst") if row[key])
    rows = dict(
        dim_location=locations,
        dim_datetime_jst=list(datetime_rows(date_days, set(map(parse_date, calendar["national_holidays"])), contracts.core_hours)),
        dim_dataset_provenance=list(sources.values()),
        fact_pedestrian_hourly=pedestrian,
        fact_transit_stop_hourly=list(transit_hours(latest, days, stops, sources["schedule-catalog"])),
        fact_weather_hourly=weather, dim_event=events, dim_event_session=sessions,
    )
    generation = dict(
        source_format=batch.index["source_format"], primary_weather_source_id=batch.index["primary_weather_source_id"],
        primary_weather_station_id=batch.index["primary_weather_station_id"], transit_target_dates=days,
        transit_catalog_source_id="schedule-catalog", calendar_source_id="clock",
        transit_feeds=[dict(uid=feed.uid, start=feed.start, end=feed.end, agency_names=feed.agency_names,
                            route_types=feed.route_types) for feed in feeds],
    )
    return rows, generation
