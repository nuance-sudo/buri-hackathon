"""Synthetic AMeDAS snapshot tests for the issue and observation time boundaries."""

from datetime import datetime
import json
from pathlib import Path
import sys

import pytest


ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from tools.forecast.amedas_now import read_morning


ACQUIRED = datetime.fromisoformat("2026-12-13T11:15:00+09:00")
ISSUED = datetime.fromisoformat("2026-12-13T03:15:00+00:00")


def point(**metrics):
    return {"prefNumber": 55, "observationNumber": 102, **metrics}


def write_snapshot(tmp_path, data):
    path = tmp_path / "snapshot.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


def test_reads_only_hours_completed_and_available_at_fetch(tmp_path):
    path = write_snapshot(tmp_path, {
        "20261213120000": point(temp=[9, 0]),
        "20261213110000": point(temp=[-1.4, 0], snow=[1, 0], precipitation1h=[0.5, 0]),
        "20261213105000": point(temp=[17, 0]),
        "20261213100000": point(temp=[10, 1], snow=[None, 0], precipitation1h=[0, 2]),
        "20261213090000": point(temp=[2, 0], snow=[0, 0], precipitation1h=[0, 0]),
        "20261213080000": point(temp=[1, 0]),
    })
    assert read_morning(path, ACQUIRED, ISSUED) == [
        {"observed_at_jst": "2026-12-13T09:00:00+09:00", "temperature_c": 2.0,
         "snow_depth_cm": 0.0, "precipitation_mm": 0.0},
        {"observed_at_jst": "2026-12-13T10:00:00+09:00", "temperature_c": None,
         "snow_depth_cm": None, "precipitation_mm": None},
        {"observed_at_jst": "2026-12-13T11:00:00+09:00", "temperature_c": -1.4,
         "snow_depth_cm": 1.0, "precipitation_mm": 0.5},
    ]


def test_accepts_observation_at_fetch_and_issue_boundary(tmp_path):
    path = write_snapshot(tmp_path, {"20261213090000": point(temp=[3, 0])})
    boundary = datetime.fromisoformat("2026-12-13T00:00:00+00:00")
    row, = read_morning(path, boundary, boundary)
    assert row["temperature_c"] == 3
    assert row["snow_depth_cm"] is None
    assert row["precipitation_mm"] is None


def test_excludes_observation_after_fetch_even_if_before_issue(tmp_path):
    path = write_snapshot(tmp_path, {"20261213110000": point(temp=[3, 0])})
    acquired = datetime.fromisoformat("2026-12-13T01:55:00+00:00")
    assert read_morning(path, acquired, ISSUED) == []


@pytest.mark.parametrize(("acquired", "issued", "message"), [
    (ACQUIRED.replace(tzinfo=None), ISSUED, "require a time zone"),
    (ACQUIRED, ISSUED.replace(tzinfo=None), "require a time zone"),
    (ISSUED, ACQUIRED, "fetched after forecast issue"),
    (datetime.fromisoformat("2026-12-12T14:55:00+00:00"), ISSUED, "JST issue date"),
])
def test_rejects_invalid_snapshot_times(tmp_path, acquired, issued, message):
    with pytest.raises(ValueError, match=message):
        read_morning(tmp_path / "not-read.json", acquired, issued)


@pytest.mark.parametrize(("data", "message"), [
    ({"20261212090000": point()}, "observation date differs"),
    ({"20261214090000": point()}, "observation date differs"),
    ({"20261213090000": point(observationNumber=103)}, "station 55102"),
    ({"2026121309000": point()}, "Invalid AMeDAS timestamp"),
    ([], "nonempty AMeDAS point snapshot"),
])
def test_rejects_wrong_day_station_and_format(tmp_path, data, message):
    path = write_snapshot(tmp_path, data)
    with pytest.raises(ValueError, match=message):
        read_morning(path, ACQUIRED, ISSUED)


def test_treats_nonnumeric_and_invalid_values_as_missing(tmp_path):
    path = write_snapshot(tmp_path, {
        "20261213090000": point(temp=[float("inf"), 0], snow=[-1, 0], precipitation1h=[1, False]),
    })
    row, = read_morning(path, ACQUIRED, ISSUED)
    assert row["temperature_c"] is None
    assert row["snow_depth_cm"] is None
    assert row["precipitation_mm"] is None
