import csv
import sys
from datetime import date, timedelta
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from tools.forecast.snow_comparison import INPUT, compare, weather


DAY = date(2026, 1, 12)


def row(offset=0, location="01", hour=5, actual=10, holiday=0, event=0,
        precipitation=0, snowfall=0, depth=0):
    return (DAY + timedelta(days=offset), location, hour, actual,
            holiday, event, precipitation, snowfall, depth)


def run(tmp_path, slots):
    source = tmp_path / "input.csv"
    report = tmp_path / "output.csv"
    with source.open("w", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(INPUT)
        writer.writerows(slots)
    compare(source, report)
    with report.open(newline="") as stream:
        return {(r["date"], r["location_id"], int(r["hour"])): r for r in csv.DictReader(stream)}


@pytest.mark.parametrize(
    ("observations", "expected"),
    [
        ((0, 0, 0), "clear"),
        ((0, 1, 0), "snow"),
        ((0.5, 1, 10), "snow"),
        ((0, 0, 1), "cover"),
        ((0.5, 0, 0), "rain"),
        ((0.5, 0, 1), "other"),
        ((0.2, 0, 0), "other"),
        ((0, 0.9, 0), "other"),
        ((0.5, None, 0), "unknown"),
    ],
)
def test_weather_thresholds(observations, expected):
    assert weather(*observations) == expected


def test_controls_require_same_slot_flags_and_dry_observation(tmp_path):
    slots = [
        row(snowfall=1, actual=0),
        row(-42, actual=0), row(42, actual=16),
        row(49, actual=100), row(1, actual=100), row(14, hour=6, actual=100),
        row(14, location="02", actual=100), row(14, holiday=1, actual=100),
        row(21, event=1, actual=100), row(28, depth=1, actual=100),
        row(35, actual=None), row(-7, depth=None, actual=100),
        row(hour=4), row(hour=23),
    ]
    rows = run(tmp_path, reversed(slots))
    result = rows[str(DAY), "01", 5]
    assert (result["actual"], result["baseline"], result["n_controls"], result["status"]) == (
        "0", "8.0", "2", "ok",
    )
    assert (str(DAY), "01", 4) not in rows
    assert rows[str(DAY), "01", 23]["status"] == "control"


def test_exclusions_retain_keys_and_distinguish_insufficient_and_zero(tmp_path):
    rows = run(tmp_path, [
        row(snowfall=1), row(-7, actual=0), row(7, actual=0),
        row(hour=6, depth=1), row(-7, hour=6),
        row(hour=7, precipitation=1, event=1), row(hour=8, actual=None),
        row(hour=9, event=None), row(hour=10, depth=None), row(hour=11, precipitation=0.1),
    ])
    for hour, reason in {
        5: "zero_baseline", 6: "insufficient_controls", 7: "event", 8: "missing_actual",
        9: "missing_flags", 10: "missing_weather", 11: "unclassified_weather",
    }.items():
        assert rows[str(DAY), "01", hour]["status"] == reason
    assert rows[str(DAY), "01", 5]["n_controls"] == "2"
    assert rows[str(DAY), "01", 5]["baseline"] == "0.0"
    assert rows[str(DAY), "01", 6]["n_controls"] == "1"
    assert rows[str(DAY), "01", 6]["baseline"] == ""


@pytest.mark.parametrize(
    ("slots", "reason"),
    [
        ([row(), row()], "duplicate"),
        ([row(actual=-1)], "count"),
        ([row(actual=1.2)], "count"),
        ([row(precipitation="nan")], "weather"),
        ([row(hour=24)], "hour"),
        ([row(holiday=2)], "flags"),
    ],
)
def test_invalid_rows_are_rejected(tmp_path, slots, reason):
    with pytest.raises(ValueError, match=reason):
        run(tmp_path, slots)
    assert not (tmp_path / "output.csv").exists()
