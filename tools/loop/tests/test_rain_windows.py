"""Synthetic onset and dry comparison windows for pedestrian counts."""

import csv
from datetime import date, timedelta
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from tools.forecast import rain_windows

DAY = date(2026, 6, 1)


def observations(day, *, location="01", start=7, end=21, actual_base=0,
                 rain=None, temperatures=None, excluded=(), missing=()):
    rain = rain or {}
    temperatures = temperatures or {}
    return [
        {"date": day.isoformat(), "location_id": location, "hour": hour,
         "actual": "" if hour in missing else actual_base + hour - start,
         "precipitation_mm": rain.get(hour, 0), "temperature_c": temperatures.get(hour, 5),
         "excluded": int(hour in excluded)}
        for hour in range(start, end + 1)
    ]


def save(path, rows):
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=rain_windows.INPUT_FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    return path


def load(path):
    with path.open(newline="", encoding="utf-8") as stream:
        return list(csv.DictReader(stream))


def test_first_onset_keeps_zeros_and_matches_weekday_hour_and_site(tmp_path):
    data = observations(DAY, rain={9: 0.5, 10: 0.2, 14: 4})
    data += observations(DAY - timedelta(weeks=6), actual_base=0)
    data += observations(DAY + timedelta(weeks=6), actual_base=20)
    data += observations(DAY + timedelta(weeks=7), actual_base=500)
    data += observations(DAY + timedelta(days=1), actual_base=500)
    data += observations(DAY + timedelta(weeks=1), location="02", actual_base=500)
    # Each excluded control fails only one condition in its early five-hour window.
    data += observations(DAY - timedelta(weeks=1), rain={10: 0.1}, actual_base=500)
    data += observations(DAY - timedelta(weeks=2), temperatures={10: 4.9}, actual_base=500)
    data += observations(DAY - timedelta(weeks=3), excluded={10}, actual_base=500)
    data += observations(DAY - timedelta(weeks=4), missing={10}, actual_base=500)
    data += observations(DAY - timedelta(weeks=5), end=10, actual_base=500)
    out = tmp_path / "matched.csv"
    rain_windows.run(save(tmp_path / "input.csv", reversed(data)), out)

    rows = load(out)
    assert list(rows[0]) == list(rain_windows.OUTPUT_FIELDS)
    assert [int(row["offset"]) for row in rows] == [-2, -1, 0, 1, 2]
    assert [float(row["actual"]) for row in rows] == [0, 1, 2, 3, 4]
    assert [float(row["baseline"]) for row in rows] == [10, 11, 12, 13, 14]
    assert [float(row["precipitation_mm"]) for row in rows] == [0, 0, 0.5, 0.2, 0]
    assert all(
        (row["date"], row["location_id"], row["hour"], row["control_dates"])
        == ("2026-06-01", "01", "9", "2026-04-20;2026-07-13")
        for row in rows
    )


def test_no_second_onset_when_first_has_too_few_controls(tmp_path):
    data = observations(DAY, rain={9: 0.5, 14: 0.5})
    data += observations(DAY + timedelta(weeks=1))
    data += observations(DAY + timedelta(weeks=2), start=12)
    out = tmp_path / "matched.csv"
    rain_windows.run(save(tmp_path / "input.csv", data), out)
    assert load(out) == []


def test_incomplete_or_cold_early_onsets_skip_to_next_valid_hour(tmp_path):
    data = observations(DAY, rain={9: 0.5, 14: 0.8, 19: 1}, temperatures={8: 4.5}, missing={15})
    data += observations(DAY - timedelta(weeks=1))
    data += observations(DAY + timedelta(weeks=1))
    out = tmp_path / "matched.csv"
    rain_windows.run(save(tmp_path / "input.csv", data), out)
    result = load(out)
    assert len(result) == 5
    assert {row["hour"] for row in result} == {"19"}


@pytest.mark.parametrize(("column", "value"), [
    ("date", "2026-02-30"),
    ("hour", -1),
    ("hour", 24),
    ("location_id", " "),
    ("actual", -1),
    ("precipitation_mm", -1),
    ("temperature_c", "Infinity"),
    ("actual", "NaN"),
    ("excluded", 2),
])
def test_invalid_values_leave_output_unwritten(tmp_path, column, value):
    data = observations(DAY, start=9, end=9)
    data[0][column] = value
    source = save(tmp_path / "input.csv", data)
    out = tmp_path / "matched.csv"
    with pytest.raises(ValueError, match="input.csv:2:"):
        rain_windows.run(source, out)
    assert not out.exists()


def test_duplicate_slots_and_existing_output_are_rejected(tmp_path):
    data = observations(DAY, start=9, end=9)
    source = save(tmp_path / "input.csv", data * 2)
    out = tmp_path / "matched.csv"
    with pytest.raises(ValueError, match="Duplicate observation slot"):
        rain_windows.run(source, out)
    save(source, data)
    out.write_text("original")
    with pytest.raises(FileExistsError):
        rain_windows.run(source, out)
    assert out.read_text() == "original"
