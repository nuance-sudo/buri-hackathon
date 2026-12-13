"""Synthetic JMA obsdl inputs with hourly interval and quality boundaries."""
import csv
from pathlib import Path
import sys

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from tools.forecast.weather_obs import read_obsdl


def obsdl(tmp_path, body, *, station="富山", subheader=False):
    """Use invented measurements in the official Toyama CSV format."""
    heading = (
        ["年月日時"] + ["気温(℃)"] * 3 + ["降水量(mm)"] * 4 + ["積雪(cm)"] * 4
    )
    detail = ["", "", "品質情報", "均質番号"] + [
        "", "現象なし情報", "品質情報", "均質番号"
    ] * 2
    headers = [["ダウンロードした時刻：2026/12/13 10:31:00"], [],
               [""] + [station] * (len(heading) - 1), heading]
    if subheader:
        headers.append([""] * len(heading))
    path = tmp_path / "obsdl.csv"
    with path.open("w", encoding="cp932", newline="") as stream:
        csv.writer(stream).writerows([*headers, detail, *body])
    return path


@pytest.mark.parametrize("subheader", [False, True])
def test_read_uses_the_hour_end_for_rain_and_preserves_zero_and_missing(tmp_path, subheader):
    path = obsdl(tmp_path, [
        ["2026/12/12 24:00:00", "-1.2", "5", "1", "2.5", "0", "8", "1", "0", "1", "8", "1"],
        ["2026/7/13 09:00:00", "33.5", "8", "1", "0", "1", "8", "1", "", "", "1", "1"],
    ], subheader=subheader)
    assert read_obsdl(path) == [
        {"observed_at_jst": "2026-07-13T09:00:00+09:00", "precipitation_mm": 0.0,
         "snow_depth_cm": None, "temperature_c": 33.5},
        {"observed_at_jst": "2026-12-13T00:00:00+09:00", "precipitation_mm": 2.5,
         "snow_depth_cm": 0.0, "temperature_c": -1.2},
    ]


def test_excludes_measurements_with_inadequate_quality(tmp_path):
    path = obsdl(tmp_path, [
        ["2026/12/13 08:00", "5.5", "4", "1", "0.5", "0", "2", "1", "", "", "0", "1"],
        ["2026/12/13 09:00", "6.3", "8", "1", "0.0", "0", "5", "1", "3", "0", "5", "1"],
    ])
    assert read_obsdl(path) == [
        {"observed_at_jst": "2026-12-13T08:00:00+09:00", "precipitation_mm": None,
         "snow_depth_cm": None, "temperature_c": None},
        {"observed_at_jst": "2026-12-13T09:00:00+09:00", "precipitation_mm": 0.0,
         "snow_depth_cm": 3.0, "temperature_c": 6.3},
    ]


def test_rejects_duplicate_instants_after_midnight_normalization(tmp_path):
    values = ["1.1", "8", "1", "0.5", "0", "8", "1", "3", "0", "8", "1"]
    path = obsdl(tmp_path, [
        ["2026/12/12 24:00", *values],
        ["2026/12/13 00:00", *values],
    ])
    with pytest.raises(ValueError, match="Duplicate JMA obsdl timestamp"):
        read_obsdl(path)


def test_rejects_non_hourly_data(tmp_path):
    path = obsdl(tmp_path, [
        ["2026/12/13 08:10", "1.1", "8", "1", "0.5", "0", "8", "1", "3", "0", "8", "1"],
    ])
    with pytest.raises(ValueError, match="hourly timestamp"):
        read_obsdl(path)


def test_rejects_data_for_a_different_station(tmp_path):
    path = obsdl(tmp_path, [], station="合成地点")
    with pytest.raises(ValueError, match="Missing JMA obsdl"):
        read_obsdl(path)


def test_reports_an_html_error_response(tmp_path):
    path = tmp_path / "response.csv"
    path.write_text("<!DOCTYPE html><p>取得に失敗しました</p>", encoding="utf-8")
    with pytest.raises(ValueError, match="received an HTML response"):
        read_obsdl(path)
