"""Synthetic input checks for the two-site passage share."""

import csv
from datetime import date
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from tools.forecast.route_pairs import COUNTS, Pair, load_pairs, share


COLUMNS = ("period", "date", "location_id", "hour", "rain_mm", "forecast_mm", *COUNTS)
DAY = date(2026, 4, 1)


def row(site, hour=13, **overrides):
    return {
        "period": "spring", "date": DAY, "location_id": site, "hour": hour,
        "rain_mm": "0.5", "forecast_mm": "0", **dict.fromkeys(COUNTS, 40), **overrides,
    }


def save(path, rows):
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=COLUMNS)
        writer.writeheader()
        writer.writerows(rows)
    return path


def test_pairs_sorted_by_slot_with_underpass_first(tmp_path):
    marier = save(tmp_path / "marier.csv", [
        row("11", 23, actual=0, forecast_mm=""),
        row("11", actual=50, chronos=70, calibrated=60, combined=62, forecast_only=65, morning_forecast=67),
    ])
    underpass = save(tmp_path / "underpass.csv", [
        row("08", 23, actual=30, forecast_mm=""),
        row("08", actual=0, chronos=10, calibrated=20, combined=22, forecast_only=25, morning_forecast=27),
        row("06", 15),
    ])
    early, late = load_pairs([marier, underpass])
    assert early == Pair(DAY, 13, 0.5, 0., (0., 50.), (10., 70.), (20., 60.), (22., 62.), (25., 65.), (27., 67.))
    assert (late.day, late.hour, late.forecast_mm, late.actual) == (DAY, 23, None, (30., 0.))
    assert share(early.actual) == 0.
    assert share(late.actual) == 1.
    assert share(early.chronos) == 0.125


@pytest.mark.parametrize("name", COUNTS)
def test_partial_counts_are_excluded_without_losing_forecasts(tmp_path, name):
    rows = [row("08", **{name: ""}), row("11"), row("11", 14, forecast_mm=2)]
    forecasts = {}
    assert load_pairs([save(tmp_path / "partial.csv", rows)], weather_by_slot=forecasts) == []
    assert forecasts == {(DAY, 13): 0., (DAY, 14): 2.}


def test_zero_observed_total_is_excluded_and_zero_forecast_total_is_preserved(tmp_path):
    rows = [
        row("08", actual=0, forecast_mm=3), row("11", actual=0, forecast_mm=3),
        row("08", 14, chronos=0, forecast_mm=""), row("11", 14, chronos=0, forecast_mm=""),
    ]
    forecasts = {}
    pair, = load_pairs([save(tmp_path / "zero.csv", rows)], weather_by_slot=forecasts)
    assert (pair.hour, pair.forecast_mm) == (14, None)
    assert share(pair.chronos) is None
    assert forecasts == {(DAY, 13): 3., (DAY, 14): None}
    assert share((1.7e308, 1.7e308)) == 0.5


def test_no_data_is_accepted_when_headers_are_valid(tmp_path):
    assert load_pairs([save(tmp_path / "empty.csv", [])]) == []


@pytest.mark.parametrize(("overrides", "reason"), [
    ({"date": "2026-04-31"}, "out of range"),
    ({"hour": 12}, "target hour"),
    ({"hour": 24}, "target hour"),
    ({"location_id": ""}, "location"),
    ({"rain_mm": -1}, "rain_mm"),
    ({"forecast_mm": "NaN"}, "forecast_mm"),
    ({"actual": "Infinity"}, "actual"),
    ({"combined": -1}, "combined"),
])
def test_invalid_values_are_rejected(tmp_path, overrides, reason):
    source = save(tmp_path / "invalid.csv", [row("08") | overrides])
    with pytest.raises(ValueError, match=reason):
        load_pairs([source])


def test_reject_duplicate_slots_across_files_and_bad_headers(tmp_path):
    source = save(tmp_path / "first.csv", [row("08", actual="")])
    second = save(tmp_path / "second.csv", [row("08")])
    with pytest.raises(ValueError, match="Duplicate"):
        load_pairs([source, second])
    second.write_text("date,hour,actual,actual\n2026-04-01,13,10,10\n")
    with pytest.raises(ValueError, match="columns"):
        load_pairs([second])


@pytest.mark.parametrize(("underpass", "marier", "reason"), [
    (row("08", actual="", forecast_mm=""), row("11"), "forecast"),
    (row("08"), row("11", 14, rain_mm=""), "morning"),
    (row("08"), row("11", rain_mm=0.25), "morning"),
])
def test_inconsistent_weather_is_rejected_even_for_incomplete_pairs(tmp_path, underpass, marier, reason):
    source = save(tmp_path / "weather.csv", [underpass, marier])
    forecasts = {}
    with pytest.raises(ValueError, match=reason):
        load_pairs([source], weather_by_slot=forecasts)
    assert forecasts == {}
