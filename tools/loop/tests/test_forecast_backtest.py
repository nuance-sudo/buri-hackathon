import csv
import io
import sys
from datetime import datetime, timedelta
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from tools.forecast.backtest import (
    JST,
    Config,
    Dataset,
    Evaluation,
    Observation,
    days,
    evaluate,
    is_core,
    issue_time,
    release_time,
)


TARGET = datetime.fromisoformat("2026-11-01").date()
DAY = timedelta(days=1)


def observation(day, hour, count, quality="ok", location="synthetic-station"):
    return Observation(location, day, hour, count, quality, is_core(hour))


def history_rows():
    return [
        observation(day, hour, (day - TARGET).days % 5 + hour)
        for day in days(TARGET - 100 * DAY, TARGET + DAY)
        for hour in range(24)
    ]


def run(rows, config=None, chronos=None):
    stream = io.StringIO()
    metrics, info = evaluate(Dataset(rows), config or Config(TARGET, TARGET, TARGET), stream, chronos=chronos)
    stream.seek(0)
    return metrics, info, list(csv.DictReader(stream))


def test_observations_respect_release_boundary_and_quality():
    day = TARGET - 2 * DAY
    dataset = Dataset([
        observation(day, 5, 0),
        observation(day, 6, 0, "all_zero_unannotated"),
        observation(day, 7, None, "missing_source_file"),
        observation(day, 9, None),
        observation(day + DAY, 5, 1),
    ])
    release = release_time(day)
    assert (release.hour, release.tzinfo) == (12, JST)
    assert dataset.history(release - timedelta(seconds=1)).count("synthetic-station", day, 5) is None
    history = dataset.history(release)
    assert history.count("synthetic-station", day, 5) == 0
    for hour in [6, 7, 8, 9]:
        assert history.count("synthetic-station", day, hour) is None
    assert dataset.history(issue_time(TARGET)).count("synthetic-station", day + DAY, 5) is None


def test_duplicate_observations_rejected():
    row = observation(TARGET, 5, 1)
    with pytest.raises(ValueError, match="duplicate observation"):
        Dataset([row, row])


def test_rolling_origin_keeps_fixed_final_period_and_excludes_unreleased_training_rows():
    config = Config(TARGET, TARGET + DAY, TARGET + DAY)
    metrics, info, predictions = run(history_rows(), config)
    assert set(metrics) == {"validation", "final"}
    for day in (TARGET, TARGET + DAY):
        fit = info["lag_blend_by_target_date"][day.isoformat()]
        assert fit["training_last_day"] == (day - 2 * DAY).isoformat()
        assert fit["training_first_day"] == (day - 57 * DAY).isoformat()
        assert fit["training_rows"] == 56 * 19
        assert 0 <= fit["weight"] <= 1
    assert len(predictions) == 48
    assert {row["issued_at_jst"] for row in predictions} == {
        issue_time(TARGET).isoformat(), issue_time(TARGET + DAY).isoformat(),
    }
    for row in predictions:
        for model in ["prior_week", "same_weekday_mean", "lag_blend"]:
            assert float(row[model]) >= 0
    assert float(predictions[5]["prior_week"]) == 8
    assert float(predictions[5]["same_weekday_mean"]) == 7.5

    modified_after_issue = [
        observation(row.day, row.hour, 9999) if row.day >= TARGET - DAY else row for row in history_rows()
    ]
    _, first, expected = run(history_rows())
    _, second, with_future_rows_changed = run(modified_after_issue)
    assert first["lag_blend_by_target_date"] == second["lag_blend_by_target_date"]
    assert [row["actual"] for row in expected] != [row["actual"] for row in with_future_rows_changed]
    for model in ["prior_week", "same_weekday_mean", "lag_blend"]:
        assert [row[model] for row in expected] == [row[model] for row in with_future_rows_changed]


def test_common_intersection_and_missing_labels():
    rows = [
        row if row.day != TARGET or row.hour not in (5, 6) else
        observation(TARGET, row.hour, 0, "all_zero_unannotated") if row.hour == 5 else
        observation(TARGET, row.hour, 0)
        for row in history_rows()
        if (row.day, row.hour) not in {(TARGET, 7), (TARGET - 7 * DAY, 8)}
    ]

    def chronos(history, target, locations):
        assert history.available_through == target - 2 * DAY
        return {(locations[0], hour): 0.0 for hour in range(24) if hour != 9}

    metrics, _, predictions = run(rows, chronos=chronos)
    core = metrics["final"]["05-23"]["all_locations"]
    assert core["slots"] == 19
    assert core["usable_labels"] == 17
    assert core["excluded_by_reason"] == {
        "all_zero_unannotated": 1,
        "absent_slot": 1,
        "missing_model_prediction": 2,
    }
    assert all(score["compared"] == 15 for score in core["models"].values())
    assert core["models"]["prior_week"]["predicted"] == 18
    assert core["models"]["lag_blend"]["predicted"] == 19
    assert predictions[6]["actual"] == "0"
    assert predictions[6]["exclusion_reason"] == ""
    assert predictions[8]["prior_week"] == ""
    assert predictions[8]["same_weekday_mean"]
    assert metrics["final"]["00-04"]["all_locations"]["models"]["chronos"]["compared"] == 5


def test_wape_is_undefined_on_zero_denominator():
    score = Evaluation(["a"])
    score.add(observation(TARGET, 5, 0), {"a": 3.0})
    assert score.result()["models"]["a"]["mae"] == 3.0
    assert score.result()["models"]["a"]["bias"] == 3.0
    assert score.result()["models"]["a"]["wape"] is None


@pytest.mark.parametrize("value", [-1.0, float("nan"), float("inf")])
def test_plugin_cannot_supply_invalid_predictions(value):
    def chronos(history, target, locations):
        return {(locations[0], 6): value}

    with pytest.raises(ValueError, match="invalid prediction"):
        run(history_rows(), chronos=chronos)
