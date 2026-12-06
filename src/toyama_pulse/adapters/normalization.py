"""Source-format transformations shared by offline fixture builds."""
import csv
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from math import isfinite
from pathlib import Path
import unicodedata

from toyama_pulse.contracts.constants import CORE_HOURS, JST, hour_start
from toyama_pulse.contracts.enums import (
    EventTimePrecision, PedestrianQualityFlag as PedQuality, TransitValidityStatus,
    WeatherQualityFlag as WeatherQuality, WeatherTimeSemantics,
)
from toyama_pulse.contracts.schemas import PEDESTRIAN_LABELS, PEDESTRIAN_METRICS


def csv_dicts(path: Path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def csv_rows(path: Path):
    with path.open(encoding="cp932", newline="") as stream:
        return list(csv.reader(stream))


def pedigree(provenance):
    return {key: provenance[key] for key in ("source_id", "dataset_version", "fetched_at_jst", "data_classification")}


def parse_pedestrian(path: Path | None, *, day, location, provenance):
    """Read a daily static matrix, including historical files with fewer metric rows."""
    hours = {hour: {} for hour in range(24)}
    notices = []
    quality = PedQuality.MISSING_SOURCE_FILE
    if path is not None:
        rows = csv_rows(path)
        header, *body = rows[1:]
        if header[:2] != ["時間", ""] or [local_time(cell) for cell in header[2:]] != [time(h) for h in hours]:
            raise ValueError(f"Expected 24 ordered JST hours in {path}")
        section = ""
        metrics = set()
        for row in body:
            if not row:
                continue
            if row[0].startswith("【お知らせ】") or (row[0] and not any(row[1:])):
                notices.append(row[0])
                continue
            if not any(row):
                continue
            group, label, *cells = row
            section = group.strip() or section
            metric = PEDESTRIAN_LABELS.get((section, unicodedata.normalize("NFKC", label).strip()))
            if metric is None or len(cells) != 24 or metric in metrics:
                raise ValueError(f"Invalid pedestrian metric row {section}/{label} in {path}")
            metrics.add(metric)
            for hour, cell in enumerate(cells):
                value = int(cell) if cell.strip() else None
                if value is not None and value < 0:
                    raise ValueError(f"Negative count for {metric} at {day} {hour}:00")
                hours[hour][metric] = value
        if "passing_count" not in metrics:
            raise ValueError(f"Missing passing_count metric in {path}")
        all_zero = all(metrics_for_hour.get("passing_count") == 0 for metrics_for_hour in hours.values())
        quality = PedQuality.OK
        if notices:
            quality = PedQuality.DEVICE_OUTAGE_NOTICE
        elif all_zero:
            quality = PedQuality.ALL_ZERO_UNANNOTATED

    attribute_metrics = {"male_count", "female_count"} | {m for m in PEDESTRIAN_METRICS if m.startswith("age_")}
    suppressed = set()
    if not location["supports_attributes"] or notices:
        suppressed.update(attribute_metrics)
    if notices and all_zero:
        suppressed.update(PEDESTRIAN_METRICS)
    for hour, counts in hours.items():
        yield {
            "location_id": location["location_id"], "observed_date_jst": day, "hour_jst": hour,
            "observed_at_jst": hour_start(day, hour),
            **{metric: None if metric in suppressed else counts.get(metric) for metric in PEDESTRIAN_METRICS},
            "is_core_observation_hour": hour in CORE_HOURS, "quality_flag": quality,
            "notice_text": "\n".join(notices) or None, **pedigree(provenance),
        }


WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")


@dataclass(frozen=True)
class Feed:
    uid: str
    version: str
    start: date
    end: date
    agency_names: tuple[str, ...]
    agencies: list[dict]
    routes: list[dict]
    stops: list[dict]
    calendars: list[dict]
    exceptions: list[dict]
    trips: dict[str, dict]
    departures: list[dict]
    provenance: dict

    @classmethod
    def read(cls, path, uid, provenance):
        info, = csv_dicts(path / "feed_info.txt")
        agencies = csv_dicts(path / "agency.txt")
        for agency in agencies:
            agency["agency_name"] = agency["agency_name"].strip()
        return cls(
            uid, info["feed_version"], date.fromisoformat(info["feed_start_date"]),
            date.fromisoformat(info["feed_end_date"]), tuple(agency["agency_name"] for agency in agencies),
            agencies, csv_dicts(path / "routes.txt"), csv_dicts(path / "stops.txt"),
            csv_dicts(path / "calendar.txt"), csv_dicts(path / "calendar_dates.txt"),
            {row["trip_id"]: row for row in csv_dicts(path / "trips.txt")},
            csv_dicts(path / "stop_times.txt"), provenance,
        )

    def active_services(self, day):
        weekday = WEEKDAYS[day.weekday()]
        services = {
            row["service_id"] for row in self.calendars
            if row[weekday] == "1" and date.fromisoformat(row["start_date"]) <= day <= date.fromisoformat(row["end_date"])
        }
        for row in self.exceptions:
            if date.fromisoformat(row["date"]) == day:
                if row["exception_type"] == "1":
                    services.add(row["service_id"])
                elif row["exception_type"] == "2":
                    services.discard(row["service_id"])
        return services


def transit_hours(feeds, days, stop_ids, catalog_provenance):
    def feed_for(day):
        return max((feed for feed in feeds if feed.start <= day <= feed.end),
                   key=lambda feed: (feed.start, feed.uid), default=None)

    def service_departures(feed, offset, active):
        for departure in feed.departures:
            trip = feed.trips[departure["trip_id"]]
            clock = departure["departure_time"]
            if not clock or departure.get("pickup_type") == "1" or trip["service_id"] not in active:
                continue
            hour = int(clock.split(":")[0]) - offset * 24
            if 0 <= hour < 24:
                yield (departure["stop_id"], hour), trip

    for day in days:
        feed = feed_for(day)
        groups = {}
        active = feed.active_services(day) if feed else set()
        if feed:
            previous_day = day - timedelta(days=1)
            # A post-midnight trip is assigned only to civil days covered by the same archive.
            # The archive supplying the civil-day row remains unambiguous at a version boundary.
            for service_day, offset, services in [(day, 0, active), (previous_day, 1, feed.active_services(previous_day))]:
                if not feed.start <= service_day <= feed.end:
                    continue
                for key, trip in service_departures(feed, offset, services):
                    groups.setdefault(key, []).append(trip)
        for stop_id in stop_ids:
            for hour in range(24):
                yield transit_slot(day, stop_id, hour, feed, active, groups.get((stop_id, hour), []), catalog_provenance)


def transit_slot(day, stop_id, hour, feed, active, trips, catalog_provenance):
    return {
        "stop_id": stop_id, "service_date_jst": day, "hour_jst": hour, "observed_at_jst": hour_start(day, hour),
        "scheduled_departures": len(trips) if feed else None,
        "active_service_ids": sorted(active | {trip["service_id"] for trip in trips}) if feed else None,
        "route_ids": sorted({trip["route_id"] for trip in trips}) if feed else None,
        "feed_uid": feed.uid if feed else None, "feed_version": feed.version if feed else None,
        "feed_start_date": feed.start if feed else None, "feed_end_date": feed.end if feed else None,
        "validity_status": TransitValidityStatus.VALID if feed else TransitValidityStatus.OUT_OF_FEED_VALIDITY,
        **pedigree(feed.provenance if feed else catalog_provenance),
    }


METRICS = {
    "気温": ("air_temperature_c", "degC", False, False),
    "降水量": ("precipitation_mm", "mm", True, True),
    "日照時間": ("sunshine_hours", "h", True, True),
    "積雪": ("snow_depth_cm", "cm", False, True),
}
UNKNOWN_WEATHER = {"": WeatherQuality.UNAVAILABLE, "×": WeatherQuality.MISSING, "///": WeatherQuality.UNAVAILABLE}
USABLE_WEATHER = frozenset({WeatherQuality.NORMAL, WeatherQuality.QUASI_NORMAL, WeatherQuality.NO_PHENOMENON})


def weather_value(raw, admits_absence):
    value = raw.strip()
    if value in UNKNOWN_WEATHER:
        return None, UNKNOWN_WEATHER[value], None
    if "#" in value:
        return None, WeatherQuality.SUSPECT, None
    if value == "--":
        if not admits_absence:
            raise ValueError("No-phenomenon mark for an unsupported metric")
        return 0.0, WeatherQuality.NO_PHENOMENON, True
    quality = {")": WeatherQuality.QUASI_NORMAL, "]": WeatherQuality.INSUFFICIENT}.get(
        value[-1], WeatherQuality.NORMAL,
    )
    parsed = float(value.rstrip(")]").strip())
    if not isfinite(parsed):
        raise ValueError(f"Non-finite weather value: {raw}")
    # A numeric zero alone does not tell us whether a phenomenon occurred.
    return parsed, quality, False if admits_absence and parsed > 0 else None


def weather_slot(timestamp, station, metric, value, raw, unit, accumulated, quality, absent, homogeneity, primary,
                 provenance):
    return {
        **pedigree(provenance), "station_id": station, "observed_date_jst": timestamp.date(),
        "hour_jst": timestamp.hour, "metric_key": metric, "observed_at_jst": timestamp,
        "value": value, "raw_value": raw, "unit": unit,
        "time_semantics": (WeatherTimeSemantics.ACCUMULATED_HOUR_SLOT if accumulated
                           else WeatherTimeSemantics.INSTANT_AT_HOUR_START),
        "quality_flag": quality, "phenomenon_absent": absent, "homogeneity_number": homogeneity,
        "is_primary_source": primary,
    }


def primary_weather(path, station, provenance):
    for row in csv_dicts(path):
        timestamp = hour_start(date.fromisoformat(row["年月日"]), 0) + timedelta(hours=int(row["時"]))
        for label, (metric, unit, accumulated, admits_absence) in METRICS.items():
            raw = row[label]
            value, quality, absent = weather_value(raw, admits_absence)
            slot = timestamp - timedelta(hours=int(accumulated))
            number = row[label + "均質番号"]
            yield weather_slot(slot, station, metric, value, raw, unit, accumulated, quality, absent,
                               int(number) if number else None, True, provenance)


def auxiliary_weather(path, station, day, provenance):
    for hour, condition, temperature, snow in csv_rows(path):
        timestamp = hour_start(day, int(hour))
        for metric, raw, unit in [("air_temperature_c", temperature, "degC"), ("weather_label", condition, "text"),
                                  ("snow_depth_cm", snow, "cm")]:
            value = float(raw) if raw and unit != "text" else None
            yield weather_slot(timestamp, station, metric, value, raw, unit, False,
                               WeatherQuality.UNVERIFIED_AUXILIARY, None, None, False, provenance)


def local_time(value):
    if value is None:
        return None
    hour, minute, *seconds = map(int, value.split(":"))
    return time(hour, minute, *seconds)


def event_rows(events, provenance):
    for entry in events:
        event = {key: value for key, value in entry.items() if key != "sessions"}
        event.update(pedigree(provenance))
        event["source_fetched_at_jst"] = event.pop("fetched_at_jst")
        sessions = []
        precision = EventTimePrecision(entry["time_precision"])
        if (len(entry["sessions"]) > 1) != (precision == EventTimePrecision.MULTI_DAY_PER_DAY_HOURS):
            raise ValueError(f"Unexpected session count for {entry['event_id']}")
        for raw in entry["sessions"]:
            day = date.fromisoformat(raw["dateJst"])
            start = local_time(raw["startTimeJst"])
            end = local_time(raw["endTimeJst"])
            expected = {
                EventTimePrecision.EXACT_DATETIME: (True, True),
                EventTimePrecision.MULTI_DAY_PER_DAY_HOURS: (True, True),
                EventTimePrecision.START_TIME_ONLY: (True, False),
                EventTimePrecision.DATE_ONLY: (False, False),
            }[precision]
            if (start is not None, end is not None) != expected or (end is not None and start >= end):
                raise ValueError(f"Invalid session time for {entry['event_id']} on {day}")
            baseline = raw.get("baselineDateJst")
            comparison = (
                raw.get("comparisonCameraId"), local_time(raw.get("comparisonWindowStartJst")),
                local_time(raw.get("comparisonWindowEndJst")),
            )
            if baseline and (not all(comparison) or end is None or not start <= comparison[1] < comparison[2] <= end):
                raise ValueError(f"Invalid comparison window for {entry['event_id']} on {day}")
            sessions.append({
                "event_id": event["event_id"], "session_date_jst": day,
                "start_time_jst": start.isoformat() if start else None,
                "end_time_jst": end.isoformat() if end else None,
                "time_precision": precision,
                "baseline_date_jst": date.fromisoformat(baseline) if baseline else None,
                "comparison_camera_id": comparison[0],
                "comparison_window_start_jst": comparison[1].isoformat() if comparison[1] else None,
                "comparison_window_end_jst": comparison[2].isoformat() if comparison[2] else None,
            })
        yield event, sessions
