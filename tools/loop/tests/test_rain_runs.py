import csv
import hashlib
import json
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from tools.forecast.rain_runs import build, source_url


TARGET = date(2026, 11, 1)


def fixture(root, hour=6, fetched="2026-10-31T21:00:00+09:00", fault=None):
    run = datetime(2026, 10, 31, hour, tzinfo=timezone.utc)
    path = root / f"{hour:02d}" / "2026-10-31.json"
    path.parent.mkdir()
    times = [(run + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M") for h in range(48)]
    values = [0.0] * 48
    values[16 - hour], values[17 - hour], values[39 - hour] = .4, None, 2.0
    if fault == "duplicate":
        times[23] = times[22]
    if fault == "negative":
        values[11] = -1
    data = {"utc_offset_seconds": 0, "hourly_units": {"precipitation": "mm"},
            "latitude": 36.7, "longitude": 137.19,
            "hourly": {"time": times, "precipitation": values}}
    path.write_text(json.dumps(data))
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    path.with_suffix(".meta").write_text(json.dumps({
        "url": source_url(run), "fetched": fetched,
        "sha256": digest if fault != "digest" else "0" * 64,
    }))


def test_preceding_hour_midnight_cap_and_gap(tmp_path):
    fixture(tmp_path)
    out = tmp_path / "rain.csv"
    build(tmp_path, out, TARGET, TARGET, False)
    with out.open() as f:
        rows = list(csv.DictReader(f))
    assert len(rows) == 23
    assert rows[0] == {"date": str(TARGET), "hour": "0", "rain": "0.4"}
    assert rows[1]["hour"] == "2" and rows[1]["rain"] == "0.0"
    assert rows[-1]["hour"] == "23" and rows[-1]["rain"] == "1.0"


def test_late_receipt_requires_replay_or_older_version(tmp_path):
    fixture(tmp_path, fetched="2026-10-31T12:00:01Z")
    out = tmp_path / "rain.csv"
    with pytest.raises(ValueError, match="No eligible"):
        build(tmp_path, out, TARGET, TARGET, False)
    fixture(tmp_path, hour=3)
    for replay, expected in [(False, 3), (True, 6)]:
        build(tmp_path, out, TARGET, TARGET, replay)
        log = json.loads(out.with_suffix(".runs.json").read_text())
        assert log["mode"] == ("archive_replay" if replay else "received_by_cutoff")
        assert datetime.fromisoformat(log["versions"][str(TARGET)]["run_utc"]).hour == expected


@pytest.mark.parametrize("fault", ["duplicate", "negative", "digest"])
def test_invalid_run(tmp_path, fault):
    fixture(tmp_path, fault=fault)
    with pytest.raises(ValueError):
        build(tmp_path, tmp_path / "rain.csv", TARGET, TARGET, True)
