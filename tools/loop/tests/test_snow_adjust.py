import csv
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from tools.forecast.snow_adjust import FIELDS, factor, replay, weather_class


def predict(tmp_path, rows):
    path = tmp_path / "snow.csv"
    result = tmp_path / "out.csv"
    with path.open("w", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(FIELDS)
        writer.writerows(rows)
    replay(path, result)
    with result.open(newline="") as stream:
        return list(csv.DictReader(stream))


def test_lag_missing_and_temporal_gaps(tmp_path):
    rows = [
        ("2026-01-01", "08", 5, 210, 100, .6, .1, 2),
        ("2026-01-02", "08", 5, 0, 100, .6, 0, 2),
        ("2026-01-03", "08", 5, 700, 100, .6, 0, 2),
        ("2026-01-03", "08", 6, None, 100, None, None, 0),
        ("2026-01-03", "09", 6, 20, 100, .6, .1, 2),
        ("2026-01-12", "08", 2, 10, 15, .6, 0, 2),
        ("2026-01-12", "08", 5, None, 100, .6, 0, 2),
    ]
    result = predict(tmp_path, rows[::-1])
    assert float(result[1]["snow"]) == 100
    assert float(result[2]["snow"]) == pytest.approx(104)
    assert float(result[3]["snow"]) == 100
    assert float(result[4]["snow"]) == 100
    assert float(result[5]["snow"]) == 15
    assert result[6]["snow"] != result[6]["precipitation"]
    rows[1] = (*rows[1][:3], 3000, *rows[1][4:])
    rows[2] = (*rows[2][:3], 0, *rows[2][4:])
    assert predict(tmp_path, rows)[:5] == result[:5]


def test_snow_buckets_and_bounds():
    assert weather_class(.5, .1, 0) == ("wet", "snow")
    assert weather_class(.1, 0, 1) == ("light", "cover")
    assert weather_class(0, 0, 0) == ("dry", "bare")
    assert weather_class(0, None, 1) == ("dry", "unknown")
    assert factor([], .8) == .8
    assert factor([3] * 100, 1) == 2.
    assert factor([0] * 100, 1) == .4


def test_invalid_inputs(tmp_path):
    row = ("2026-01-03", "08", 6, None, 100, 0, 0, 0)
    with pytest.raises(ValueError):
        predict(tmp_path, [row, row])
    with pytest.raises(ValueError):
        predict(tmp_path, [(*row[:-1], -1)])
