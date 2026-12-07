"""Verify anonymous event, weather and comparison contracts (Stage 1, offline)."""

import csv
from datetime import date, datetime, time
import io
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[3]
FIXTURE = ROOT / "data" / "fixtures" / "synthetic" / "events-weather"
JST = ZoneInfo("Asia/Tokyo")
sys.path.insert(0, str(ROOT))

from fabric.toyama_pulse_fabric.weather import parse_obsdl


def fixture_json(name):
    return json.loads((FIXTURE / name).read_text(encoding="utf-8"))


def comparison_result(observed, baseline):
    if observed is None or baseline is None:
        return None, None
    change = observed - baseline
    return change, change / baseline if baseline else None


def test_synthetic_event_weather_files_are_separated_and_anonymous():
    forbidden = (
        "siminplaza", "jma.go.jp", "toyama-ai", "zennoh.or.jp", "tohokatsu",
        "グランドプラザ", "富山", "総曲輪", "ザ・スゴ技ショー", "とやま米フェスタ",
    )
    for path in FIXTURE.rglob("*"):
        assert not path.is_symlink()
        if path.is_file():
            encoding = "cp932" if path.suffix == ".csv" else "utf-8"
            text = path.read_text(encoding=encoding)
            assert not any(token in text.casefold() for token in forbidden), path
            for url in re.findall(r"https?://[^\s`\"]+", text):
                assert urlsplit(url).hostname == "example.invalid", path


def test_event_master_contract_and_precision():
    master = fixture_json("events_master.json")
    assert master["dataClassification"] == "synthetic_fixture"
    assert master["timezone"] == "Asia/Tokyo"
    assert master["crs"] == "EPSG:4326"
    assert [event["event_id"] for event in master["events"]] == ["SYN_EVT_01", "SYN_EVT_02", "SYN_EVT_03"]
    assert {event["timePrecision"] for event in master["events"]} == {
        "exact_datetime", "date_only", "multi_day_per_day_hours",
    }
    allowed = {"exact_datetime", "date_only", "multi_day_per_day_hours", "start_time_only"}
    for event in master["events"]:
        assert event["sourceUrl"].startswith("https://example.invalid/events/")
        fetched = datetime.fromisoformat(event["sourceFetchedAt"])
        assert fetched.utcoffset() == fetched.astimezone(JST).utcoffset()
        precision = event["timePrecision"]
        assert precision in allowed
        sessions = event["sessions"]
        assert len(sessions) >= (2 if precision == "multi_day_per_day_hours" else 1)
        assert len(sessions) == len({session["dateJst"] for session in sessions})
        for session in sessions:
            assert date.fromisoformat(session["dateJst"]) < fetched.date()
            start, end = session["startTimeJst"], session["endTimeJst"]
            if precision == "date_only":
                assert start is None and end is None
            elif precision == "start_time_only":
                assert time.fromisoformat(start) and end is None
            else:
                assert time.fromisoformat(start) < time.fromisoformat(end)
        venue = event["venue"]
        assert -180 <= venue["longitude"] <= 180
        assert -90 <= venue["latitude"] <= 90
        assert venue["coordinatePrecision"] == "synthetic_reference"
        assert event["nearbyCameraIds"] == ["SYN_01"]


def test_station_obsdl_matches_normalized_weather():
    comparison = fixture_json("comparison.json")
    assert all(comparison[key] == value for key, value in {
        "dataClassification": "synthetic_fixture", "timezone": "Asia/Tokyo", "crs": "EPSG:4326",
    }.items())
    raw = (FIXTURE / "station_hourly.csv").read_bytes()
    assert raw.count(b"\r\n") == raw.count(b"\n") == len(comparison["weather"]) + 5
    source = dict(source_id="station", dataset_version="v1", fetched_at_jst="2001-02-18T12:00:00+09:00",
                  data_classification="synthetic_fixture")
    station = "SYN_MET_01"
    rows = list(parse_obsdl(raw, station, source, station_name=station))
    slots = {}
    for row in rows:
        key = row["observed_date_jst"], row["hour_jst"]
        slots.setdefault(key, {})[row["metric_key"]] = row["value"]
    normalized = [
        dict(dateJst=day, hourJst=hour, precipitationMm=metrics["precipitation_mm"],
             sunshineHours=metrics["sunshine_hours"])
        for (day, hour), metrics in slots.items()
    ]
    assert [item["hourJst"] for item in normalized[:4]] == [10, 11, 12, 13]
    assert normalized == comparison["weather"]
    assert all(row["homogeneity_number"] == 1 for row in rows)
    assert {row["quality_flag"] for row in rows} == {
        "normal", "no_phenomenon", "missing", "unavailable", "quasi_normal", "insufficient", "suspect",
    }
    assert [(row["quality_flag"], row["phenomenon_absent"]) for row in rows[:6]] == [
        ("normal", False), ("normal", False), ("missing", None), ("unavailable", None),
        ("no_phenomenon", True), ("quasi_normal", False),
    ]
    assert [(row["raw_value"], row["value"], row["quality_flag"]) for row in rows[-2:]] == [
        ("0.2", None, "suspect"), ("", None, "suspect"),
    ]


def test_camera_weather_csv_compatibility():
    raw = (FIXTURE / "weather_20010210.csv").read_bytes()
    assert raw.count(b"\r\n") == raw.count(b"\n") == 24
    rows = list(csv.reader(io.StringIO(raw.decode("cp932"))))
    assert [int(row[0]) for row in rows] == list(range(24))
    weather = {}
    for hour, label, temperature, snow_depth in rows:
        weather[int(hour)] = (
            label or None,
            float(temperature) if temperature else None,
            float(snow_depth) if snow_depth else None,
        )
    assert weather[10] == ("晴", 12.5, 0.0)
    assert weather[11] == (None, None, None)
    assert weather[13] == ("雨", 12.5, 1.0)


def test_period_intersection_and_ripple_comparison():
    events = fixture_json("events_master.json")["events"]
    fixture = fixture_json("comparison.json")
    pedestrian_start, pedestrian_end = map(date.fromisoformat, fixture["pedestrianCoverage"])
    weather_start, weather_end = map(date.fromisoformat, fixture["weatherCoverage"])
    start, end = max(pedestrian_start, weather_start), min(pedestrian_end, weather_end)
    assert (start.isoformat(), end.isoformat()) == ("2001-02-03", "2001-02-17")
    overlapping = {
        event["event_id"]: [
            session["dateJst"] for session in event["sessions"]
            if start <= date.fromisoformat(session["dateJst"]) <= end
        ]
        for event in events
    }
    assert overlapping == {
        "SYN_EVT_01": ["2001-02-10"], "SYN_EVT_02": [], "SYN_EVT_03": ["2001-02-17"],
    }

    candidate, = events[0]["baselineCandidates"]
    event_day = candidate["eventDateJst"]
    baseline_day = candidate["dateJst"]
    assert event_day == events[0]["sessions"][0]["dateJst"]
    assert date.fromisoformat(event_day).weekday() == date.fromisoformat(baseline_day).weekday()
    assert fixture["cameraId"] in events[0]["nearbyCameraIds"]

    precipitation = {
        (row["dateJst"], row["hourJst"]): row["precipitationMm"] for row in fixture["weather"]
    }
    hours = fixture["hoursJst"]
    observed = dict(zip(hours, fixture["passingCounts"][event_day], strict=True))
    baseline = dict(zip(hours, fixture["passingCounts"][baseline_day], strict=True))
    same_weather = [
        hour for hour in hours
        if precipitation[(event_day, hour)] is not None
        and precipitation[(event_day, hour)] == precipitation[(baseline_day, hour)]
    ]
    assert same_weather == [10, 12]
    assert comparison_result(observed[10], baseline[10]) == (5, None)
    assert comparison_result(observed[11], baseline[11]) == (None, None)
    assert comparison_result(observed[12], baseline[12]) == (10, 0.5)
    assert comparison_result(observed[13], baseline[13]) == (0, None)
    matched = [hour for hour in same_weather if observed[hour] is not None and baseline[hour] is not None]
    assert len(matched) == 2
    assert comparison_result(
        sum(observed[hour] for hour in matched), sum(baseline[hour] for hour in matched),
    ) == (15, 0.75)
