"""Verify anonymous event, weather and comparison contracts (Stage 1, offline)."""

import csv
from datetime import date, datetime, time
import io
import json
from pathlib import Path
import re
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import pytest

ROOT = Path(__file__).resolve().parents[3]
FIXTURE = ROOT / "data" / "fixtures" / "synthetic" / "events-weather"
SAMPLES = ROOT / "data" / "samples"
JST = ZoneInfo("Asia/Tokyo")


def fixture_json(name):
    return json.loads((FIXTURE / name).read_text(encoding="utf-8"))


def station_value(raw, *, supports_no_phenomenon):
    # A documented absence of a phenomenon contributes zero, with separate provenance.
    if raw == "--":
        assert supports_no_phenomenon
        return 0.0, "no_phenomenon"
    if raw in ("×", "///"):
        return None, "missing"
    if raw == "":
        return None, "unavailable"
    if raw == "#":
        return None, "suspect"
    if raw.endswith("]"):
        return float(raw[:-1]), "insufficient"
    if raw.endswith(")"):
        return float(raw[:-1]), "quasi_normal"
    return float(raw), "normal"


def comparison_result(observed, baseline):
    if observed is None or baseline is None:
        return None, None
    change = observed - baseline
    return change, change / baseline if baseline else None


def test_synthetic_event_weather_files_are_separated_and_anonymous():
    assert not FIXTURE.resolve().is_relative_to(SAMPLES.resolve())
    forbidden = (
        "siminplaza", "jma.go.jp", "toyama-ai", "zennoh.or.jp", "tohokatsu",
        "グランドプラザ", "富山", "総曲輪", "ザ・スゴ技ショー", "とやま米フェスタ",
    )
    for path in FIXTURE.rglob("*"):
        assert not path.is_symlink()
        if path.is_file():
            encoding = "cp932" if path.name.startswith("weather_") else "utf-8"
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


def test_station_weather_symbols_match_normalized_weather():
    comparison = fixture_json("comparison.json")
    assert all(comparison[key] == value for key, value in {
        "dataClassification": "synthetic_fixture", "timezone": "Asia/Tokyo", "crs": "EPSG:4326",
    }.items())
    normalized = []
    quality = []
    with (FIXTURE / "station_hourly.csv").open(encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            precip, precip_quality = station_value(row["precipitationRaw"], supports_no_phenomenon=True)
            sun, sun_quality = station_value(row["sunshineRaw"], supports_no_phenomenon=True)
            normalized.append({
                "dateJst": row["dateJst"], "hourJst": int(row["hourEndingJst"]) - 1,
                "precipitationMm": precip, "sunshineHours": sun,
            })
            quality.append((precip_quality, sun_quality))
    assert [item["hourJst"] for item in normalized[:4]] == [10, 11, 12, 13]
    assert normalized == comparison["weather"]
    assert quality[:3] == [("normal", "normal"), ("missing", "unavailable"), ("no_phenomenon", "quasi_normal")]
    assert normalized[0]["precipitationMm"] == normalized[0]["sunshineHours"] == 0.0
    assert normalized[1]["precipitationMm"] is normalized[1]["sunshineHours"] is None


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


@pytest.mark.parametrize(("raw", "expected"), [
    ("1.2]", (1.2, "insufficient")), ("///", (None, "missing")), ("#", (None, "suspect")),
])
def test_station_weather_additional_quality_codes(raw, expected):
    assert station_value(raw, supports_no_phenomenon=False) == expected
