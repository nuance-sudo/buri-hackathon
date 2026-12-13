"""Synthetic examples for selecting and evaluating afternoon precipitation corrections."""

import csv
from datetime import date, timedelta
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from tools.forecast import afternoon
from tools.forecast.morning_weather import SHRINK, TRAIN, Morning, Slot, predict

DRY = Morning(rain_mm=0, depth_cm=0, temp_c=10)
WET = Morning(rain_mm=0.5, depth_cm=0, temp_c=10)
WINTER = date(2026, 1, 1)
AUTUMN = date(2026, 10, 1)


def test_precipitation_bucket_boundaries_and_morning_fallback():
    assert list(afternoon.buckets("07", 16, WET, None)) == []
    assert list(afternoon.buckets("07", 16, WET, 0.099)) == [
        ("forecast_only", ("07", True, 0)),
        ("morning_forecast", ("07", True, 0, True)),
    ]
    assert list(afternoon.buckets("07", 17, WET, 0.1)) == [
        ("forecast_only", ("07", False, 1)),
        ("morning_forecast", ("07", False, 1, True)),
    ]
    assert list(afternoon.buckets("07", 23, DRY, 0.5)) == [
        ("forecast_only", ("07", False, 2)),
        ("morning_forecast", ("07", False, 2, False)),
    ]
    assert list(afternoon.buckets("07", 13, Morning(), 0.5)) == [
        ("forecast_only", ("07", True, 2)),
    ]


def test_training_uses_both_inclusive_boundaries_and_ignores_other_days():
    first, last = TRAIN
    history = [Slot(first, "07", 13, 20, 50), Slot(last, "07", 13, 80, 50)]
    outside = [
        Slot(first - timedelta(days=1), "07", 13, 900, 50),
        Slot(last + timedelta(days=1), "07", 13, 900, 50),
        Slot(WINTER, "07", 13, 900, 50),
        Slot(AUTUMN, "07", 13, 900, 50),
    ]
    weather = {row.day: DRY for row in history + outside}
    runs = {first: {13: 0}, last: {13: 0.5}, **{row.day: {13: 0.5} for row in outside}}

    prior, factors = afternoon.train(history, weather, runs)
    assert afternoon.train(history + outside, weather, runs) == (prior, factors)
    up = 1 + 0.5 / (1 + SHRINK)
    down = 1 - 0.5 / (1 + SHRINK)
    assert factors == pytest.approx({
        ("07", True, 0): down, ("07", True, 0, False): down,
        ("07", True, 2): up, ("07", True, 2, False): up,
    })
    base = predict(prior, "07", 13, 50, DRY)
    extra = afternoon.extend(factors, base, "07", 13, DRY, 0.5)
    assert extra["forecast_only"] == pytest.approx(60 * up - 10)
    assert extra["morning_forecast"] == pytest.approx(extra["forecast_only"])


def test_missing_or_unseen_weather_uses_the_corresponding_base():
    factors = {("07", True, 2): 0.65, ("07", True, 2, True): 0.65}
    base = {"calibrated": 4., "combined": 8.}
    fallback = {"forecast_only": 4., "morning_forecast": 8.}
    assert afternoon.extend(factors, base, "07", 13, WET, None) == {"forecast_mm": None, **fallback}
    assert afternoon.extend(factors, base, "07", 17, WET, 0.5) == {"forecast_mm": 0.5, **fallback}
    assert afternoon.extend(factors, base, "07", 13, Morning(), 0.5) == {
        "forecast_mm": 0.5, "forecast_only": 0., "morning_forecast": 8.,
    }
    result = afternoon.extend(factors, base, "07", 13, WET, 0.5)
    assert result == pytest.approx({"forecast_mm": 0.5, "forecast_only": 0., "morning_forecast": 1.7})
    assert base == {"calibrated": 4., "combined": 8.}


def test_evaluation_keeps_missing_forecasts_in_common_slots_and_labels_transitions(tmp_path):
    first = TRAIN[0]
    low, wet, no_run = [WINTER + timedelta(days=i) for i in range(3)]
    samples = [
        Slot(first, "07", 13, 50, 50),
        Slot(low, "07", 13, 0, 50),
        Slot(low, "07", 16, 25, 50),
        Slot(low, "07", 23, 50, 50),
        Slot(wet, "07", 13, 75, 50),
        Slot(wet, "07", 17, 100, 50),
        Slot(no_run, "07", 13, 50, 50),
        Slot(AUTUMN, "07", 15, 20, 50),
        Slot(date(2026, 7, 31), "07", 22, 70, 50),
        Slot(date(2026, 8, 1), "07", 22, 999, 50),
    ]
    weather = {first: DRY, low: DRY, wet: WET}
    runs = {first: {13: 0}, low: {13: 0, 16: 0.5, 23: None}, wet: {13: 0.499, 17: 0.5}, AUTUMN: {15: 0.5}}
    output = tmp_path / "forecasts.csv"
    report = afternoon.evaluate(samples, weather, runs, output)

    winter = report["winter"]
    assert (winter["all"]["days"], winter["all"]["slots"]) == (3, 6)
    assert winter["all"]["models"]["morning_forecast"] == {"mae": 25., "wape": 0.5}
    assert winter["all"]["gain_vs_morning_ci95"] == [0., 0.]
    assert winter["all"]["improved_days"] == 0
    assert winter["afternoon"]["slots"] == 4
    assert winter["evening"]["slots"] == 2
    for tag in ("low_to_low", "low_to_wet", "wet_to_low", "wet_to_wet"):
        assert winter[tag]["slots"] == 1
    assert winter["low_to_low"]["models"]["morning_forecast"]["wape"] is None
    assert winter["missing_forecast"]["slots"] == 2
    autumn = report["autumn"]
    assert autumn["all"]["slots"] == 1
    assert autumn["all"]["gain_vs_morning_ci95"] is None
    assert autumn["low_to_wet"]["slots"] == 0
    assert autumn["missing_forecast"]["slots"] == 0
    assert report["summer"]["all"]["slots"] == 1

    with output.open(newline="", encoding="utf-8") as stream:
        exported = {(row["date"], int(row["hour"])): row for row in csv.DictReader(stream)}
    assert len(exported) == 8
    assert exported[str(low), 13]["forecast_mm"] == "0"
    for day, hour in [(low, 23), (no_run, 13)]:
        row = exported[str(day), hour]
        assert row["forecast_mm"] == ""
        assert row["forecast_only"] == row["calibrated"]
        assert row["morning_forecast"] == row["combined"]
    with pytest.raises(FileExistsError):
        afternoon.evaluate(samples, weather, runs, output)


def test_uncertainty_is_a_paired_improvement_against_morning_weather(tmp_path):
    first, last = TRAIN
    next_day = WINTER + timedelta(days=1)
    slots = [
        Slot(first, "07", 13, 20, 50),
        Slot(last, "07", 13, 80, 50),
        Slot(WINTER, "07", 13, 80, 50),
        Slot(next_day, "07", 13, 80, 50),
    ]
    weather = {slot.day: DRY for slot in slots}
    runs = {slot.day: {13: 0.5} for slot in slots}
    runs[first][13] = 0
    report = afternoon.evaluate(slots, weather, runs, tmp_path / "forecasts.csv")["winter"]["all"]

    gain = 30 / (1 + SHRINK)
    assert report["models"]["combined"]["mae"] == 30
    assert report["models"]["morning_forecast"]["mae"] == pytest.approx(30 - gain)
    assert report["gain_vs_morning_ci95"] == pytest.approx([gain, gain])
    assert report["improved_days"] == 2


def test_duplicate_targets_across_saved_inputs_are_rejected(tmp_path):
    first, second = tmp_path / "base.csv", tmp_path / "other.csv"
    header = "date,location_id,hour,actual,chronos\n"
    row = "2026-01-01,07,13,100,80\n"
    first.write_text(header + row, encoding="utf-8")
    second.write_text(header + row, encoding="utf-8")
    assert list(afternoon.read_inputs([first])) == [Slot(WINTER, "07", 13, 100, 80)]
    with pytest.raises(ValueError, match="Duplicate forecast slot across inputs"):
        list(afternoon.read_inputs([first, second]))
