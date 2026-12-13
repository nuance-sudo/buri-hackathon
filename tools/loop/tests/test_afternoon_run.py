"""Exercise the saved forecast and issue-time checks using synthetic data."""

from datetime import date, datetime, timedelta, timezone
from hashlib import sha256
import json
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from tools.forecast.afternoon_run import read_run

DAY = date(2026, 1, 1)
URL = (
    "https://single-runs-api.open-meteo.com/v1/forecast?longitude=137.21"
    "&latitude=36.70&models=ecmwf_ifs&run=2025-12-31T12%3A00"
    "&hourly=precipitation%2Csnowfall%2Ctemperature_2m&forecast_days=2"
)
ISSUE = datetime.fromisoformat("2026-01-01T12:16:00+09:00")
INIT = datetime.fromisoformat("2025-12-31T12:00:00+00:00")


def store_snapshot(folder, *, day=DAY, change_forecast=None, **receipt_fields):
    init = INIT + (day - DAY)
    forecast = {
        "latitude": 36.731106,
        "longitude": 137.2441,
        "hourly_units": {"precipitation": "mm"},
        "utc_offset_seconds": 0,
        "hourly": {
            "time": [(init + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(48)],
            "precipitation": [None, *range(1, 48)],
        },
    }
    forecast["hourly"]["precipitation"][19:21] = [None, 0]
    if change_forecast:
        change_forecast(forecast)
    raw = json.dumps(forecast).encode()
    (folder / f"{day}.json").write_bytes(raw)
    receipt = {"url": URL.replace(str(INIT.date()), str(init.date())), "fetched": "2026-01-01T03:16:00+00:00", "sha256": sha256(raw).hexdigest()}
    (folder / f"{day}.meta").write_text(json.dumps({**receipt, **receipt_fields}))


def test_aligns_totals_by_interval_end_including_next_midnight(tmp_path):
    store_snapshot(tmp_path)
    amounts = read_run(tmp_path, DAY, issued_at=ISSUE.astimezone(timezone.utc))
    assert amounts == {
        13: 17, 14: 18, 15: None, 16: 0, 17: 21, 18: 22, 19: 23, 20: 24, 21: 25, 22: 26, 23: 27,
    }


def test_archive_replay_accepts_late_acquisition_only_when_issue_is_omitted(tmp_path):
    store_snapshot(tmp_path, fetched="2026-01-02T03:00:00+00:00")
    assert read_run(tmp_path, DAY)[13] == 17
    with pytest.raises(ValueError, match="fetched after"):
        read_run(tmp_path, DAY, issued_at=ISSUE)


@pytest.mark.parametrize("issue", [
    ISSUE.replace(tzinfo=None),
    ISSUE.replace(hour=11),
    ISSUE + timedelta(days=1),
])
def test_issue_requires_target_day_local_noon_hour(tmp_path, issue):
    store_snapshot(tmp_path)
    with pytest.raises(ValueError, match="offset|noon"):
        read_run(tmp_path, DAY, issued_at=issue)


@pytest.mark.parametrize(("changes", "error"), [
    ({"sha256": "0" * 64}, "digest"),
    ({"url": URL.replace("ecmwf_ifs", "jma_msm")}, "URL"),
    ({"url": URL.replace("T12%3A00", "T00%3A00")}, "initialisation"),
    ({"url": URL.replace("36.70", "36.77")}, "URL"),
    ({"url": URL.replace(".open-meteo.com", ".example.org")}, "URL"),
    ({"url": URL + "&timezone=Asia%2FTokyo"}, "URL"),
    ({"fetched": "2025-12-31T11:59:59+00:00"}, "acquisition"),
    ({"fetched": "2025-12-31T13:00:00"}, "acquisition"),
])
def test_rejects_invalid_receipts(tmp_path, changes, error):
    store_snapshot(tmp_path, **changes)
    with pytest.raises(ValueError, match=error):
        read_run(tmp_path, DAY)


@pytest.mark.parametrize(("changes", "error"), [
    ({"latitude": 35.0}, "grid"),
    ({"longitude": 0}, "grid"),
    ({"hourly_units": {"precipitation": "inch"}}, "units"),
    ({"utc_offset_seconds": 32400}, "offset"),
])
def test_rejects_wrong_grid_units_or_offset(tmp_path, changes, error):
    store_snapshot(tmp_path, change_forecast=lambda data: data.update(changes))
    with pytest.raises(ValueError, match=error):
        read_run(tmp_path, DAY)


def test_rejects_missing_target_coverage(tmp_path):
    def truncate(data):
        data["hourly"] = {key: values[:27] for key, values in data["hourly"].items()}

    store_snapshot(tmp_path, change_forecast=truncate)
    with pytest.raises(ValueError, match="cover all target hours"):
        read_run(tmp_path, DAY)


def test_rejects_misaligned_timestamps_and_values(tmp_path):
    store_snapshot(tmp_path, change_forecast=lambda data: data["hourly"]["time"].pop())
    with pytest.raises(ValueError, match="lengths differ"):
        read_run(tmp_path, DAY)

    def duplicate_hour(data):
        data["hourly"]["time"][17] = data["hourly"]["time"][16]

    store_snapshot(tmp_path, change_forecast=duplicate_hour)
    with pytest.raises(ValueError, match="UTC axis"):
        read_run(tmp_path, DAY)


@pytest.mark.parametrize("value", [True, "1", -1, float("nan"), float("inf")])
def test_rejects_invalid_precipitation(tmp_path, value):
    def alter(data):
        data["hourly"]["precipitation"][17] = value

    store_snapshot(tmp_path, change_forecast=alter)
    with pytest.raises(ValueError, match="Invalid precipitation"):
        read_run(tmp_path, DAY)


def test_issue_uses_saved_forecast_and_protects_original(tmp_path, monkeypatch):
    from tools.forecast import afternoon
    from tools.forecast.chronos import REVISION

    class Clock(datetime):
        @classmethod
        def now(cls, tz):
            return ISSUE.astimezone(tz)

    monkeypatch.setattr(afternoon, "datetime", Clock)
    history = tmp_path / "train.csv"
    history.write_text("date,location_id,hour,actual,chronos\n2025-01-01,07,13,45,30\n")
    store_snapshot(tmp_path)
    store_snapshot(tmp_path, day=date(2025, 1, 1))
    snap = tmp_path / "morning.json"
    snap.write_text(json.dumps({f"20260101{h:02}0000": dict(
        prefNumber=55, observationNumber=102, temp=[4, 0], snow=[0, 0], precipitation1h=[0, 0],
    ) for h in [9, 10, 11]}))
    receipt = tmp_path / "morning.meta"
    receipt.write_text(json.dumps({"sha256": sha256(snap.read_bytes()).hexdigest(), "fetched": ISSUE.isoformat()}))
    original = tmp_path / "intraday.json"
    base = dict(kind="intraday", input_id="demo", target_day_jst=str(DAY),
                issued_at_jst="2026-01-01T02:00:00+09:00", hourly=[],
                metadata={"model": "amazon/chronos-3-mini", "revision": REVISION},
                rows=[dict(location_id="07", target_at_jst=f"{DAY}T{h}:00:00+09:00", predicted_count=30)
                      for h in (13, 23)])
    original.write_text(json.dumps(base))
    args = ([history], [], tmp_path, original, snap, receipt)
    result = afternoon.issue(*args)
    assert json.loads(original.read_bytes()) == base
    assert result["kind"] == "afternoon_weather_experiment"
    assert result["forecast_receipt"]["url"] == URL
    assert [r["forecast_mm"] for r in result["rows"]] == [17, 27]
    assert all("morning_forecast" in r for r in result["rows"])
    store_snapshot(tmp_path, fetched=(ISSUE + timedelta(seconds=1)).isoformat())
    with pytest.raises(ValueError, match="after"):
        afternoon.issue(*args)
    store_snapshot(tmp_path, change_forecast=lambda d: d["hourly"].update(precipitation=[None] * 48))
    with pytest.raises(ValueError, match="No precipitation"):
        afternoon.issue(*args)
