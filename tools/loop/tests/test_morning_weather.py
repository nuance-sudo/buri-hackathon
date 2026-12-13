import csv
from datetime import date, datetime
from hashlib import sha256
import json
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from tools.forecast.morning_weather import (
    MODELS, Morning, Slot, evaluate, fit, load_slots, mornings, predict, summarize,
)
from tools.forecast.chronos import REVISION
from tools.forecast.noon_trial import trial

D = date.fromisoformat
T = datetime.fromisoformat
TRAIN_DAY = D("2025-02-01")
TEST_DAY = D("2026-02-01")
WET = Morning(1, 0, 5)
DRY = Morning(0, 0, 7)


def test_precipitation_uses_only_three_completed_hours_and_missing_is_unknown():
    def row(hour, amount):
        return dict(observed_at_jst=f"2025-02-01T{hour:02}:00:00+09:00", precipitation_mm=amount,
                    snow_depth_cm=0, temperature_c=hour)
    rows = [row(8, 99), row(9, 0.5), row(10, 0), row(11, 1), row(12, 99), row(17, 200)]
    assert mornings(rows)[TRAIN_DAY] == Morning(1.5, 0, 11)
    assert mornings(rows[2:])[TRAIN_DAY].rain_mm is None
    with pytest.raises(ValueError, match="Duplicate"):
        mornings(rows + [row(10, 0)])


def test_holdout_labels_do_not_affect_fit_or_predictions(tmp_path):
    rows = [Slot(TRAIN_DAY, "a", 13, 20, 50), Slot(D("2025-02-02"), "a", 13, 80, 50)]
    obs = {TRAIN_DAY: WET, D("2025-02-02"): DRY, TEST_DAY: WET}
    future = Slot(TEST_DAY, "a", 13, 1000, 50)
    fitted = fit(rows, obs)
    assert fitted == fit(rows + [future], obs)
    wet = predict(fitted, "a", 13, 50, WET)
    assert wet["rain"] < wet["calibrated"] < predict(fitted, "a", 13, 50, DRY)["rain"]
    assert wet["combined"] == wet["rain"]
    assert predict(fitted, "a", 13, 50, Morning(1, None, 5))["combined"] == wet["rain"]
    assert predict(fitted, "a", 13, 50, Morning())["combined"] == wet["calibrated"]
    assert predict(fitted, "a", 17, 50, WET)["combined"] == 50
    assert predict(fitted, "b", 13, 50, WET)["combined"] == 50
    report = evaluate(rows + [future], obs, tmp_path / "forecast.csv")
    assert report["winter"]["all"]["slots"] == 1
    assert report["winter"]["wet"]["models"]["combined"]["mae"] == pytest.approx(1000 - wet["combined"])
    assert report["autumn"]["all"]["slots"] == 0
    with (tmp_path / "forecast.csv").open() as f:
        assert float(next(csv.DictReader(f))["rain"]) == wet["rain"]


def test_limits_and_zero_when_observation_sum_is_zero():
    rows = [Slot(TRAIN_DAY, "a", 13, 0, 1000)]
    fitted = fit(rows, {TRAIN_DAY: WET})
    assert predict(fitted, "a", 13, 0, WET)["combined"] == 0
    assert predict(fitted, "a", 13, 10, WET)["combined"] == 3
    assert summarize([(rows[0], dict.fromkeys(MODELS, 5))])["models"]["rain"]["wape"] is None


def test_paired_day_resampling():
    rows = [(Slot(day, "a", 13, 10, 11), {**dict.fromkeys(MODELS, 11), "combined": 10})
            for day in [TEST_DAY, D("2026-02-02")]]
    summary = summarize(rows)
    assert summary["gain_vs_calibrated_ci95"] == [1, 1]
    assert summary["improved_days"] == 2


def test_slot_input_guards(tmp_path):
    source = tmp_path / "base.csv"
    header = "date,location_id,hour,actual,chronos\n"
    accepted = "2025-02-01,a,13,0,10\n"
    source.write_text(header + accepted + "2025-02-01,b,13,,10\n")
    assert list(load_slots(source)) == [Slot(TRAIN_DAY, "a", 13, 0, 10)]
    for suffix in [accepted * 2, "2025-02-01,a,12,0,10", "2025-02-01,a,13,0,nan"]:
        source.write_text(header + suffix)
        with pytest.raises(ValueError):
            list(load_slots(source))


def test_noon_trial_does_not_replace_original_or_use_late_weather(tmp_path):
    path = tmp_path / "morning.json"
    path.write_text(json.dumps({f"20260201{h:02}0000": dict(
        prefNumber=55, observationNumber=102, temp=[5, 0], snow=[0, 0], precipitation1h=[0, 0],
    ) for h in [9, 10, 11]}))
    receipt = {"fetched": "2026-02-01T12:06:00+09:00", "sha256": sha256(path.read_bytes()).hexdigest()}
    baseline = dict(kind="intraday", input_id="x", target_day_jst="2026-02-01",
                    issued_at_jst="2026-02-01T02:00:00+09:00",
                    hourly=[], metadata={"model": "amazon/chronos-3-mini", "revision": REVISION},
                    rows=[dict(location_id="a", target_at_jst=f"2026-02-01T{h}:00:00+09:00",
                               predicted_count=10) for h in [11, 12, 13]])
    raw = json.dumps(baseline)
    issued = T("2026-02-01T12:15:00+09:00")
    result = trial(baseline, {}, path, receipt, issued)
    assert len(result["rows"]) == 1 and result["rows"][0]["chronos"] == 10
    assert raw == json.dumps(baseline)
    with pytest.raises(ValueError, match="after"):
        trial(baseline, {}, path, receipt, T("2026-02-01T12:05:00+09:00"))
    with pytest.raises(ValueError, match="hash"):
        trial(baseline, {}, path, {**receipt, "sha256": "wrong"}, issued)
    with pytest.raises(ValueError, match="same-day"):
        trial({**baseline, "issued_at_jst": "2026-02-01T12:30:00+09:00"}, {}, path, receipt, issued)
    with pytest.raises(ValueError, match="same-day"):
        trial({**baseline, "hourly": [{"passing_count": 0}]}, {}, path, receipt, issued)
    with pytest.raises(ValueError, match="same-day"):
        trial({**baseline, "metadata": {**baseline["metadata"], "revision": "other"}}, {}, path, receipt, issued)
