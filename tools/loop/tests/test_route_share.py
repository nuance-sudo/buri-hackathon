"""Synthetic tests for the aggregate passage-share experiment."""

import csv
from dataclasses import replace
from datetime import date, timedelta
from hashlib import sha256
import json
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from tools.forecast import route_share
from tools.forecast.route_pairs import COUNTS, Pair


DAY = date(2026, 8, 3)


def pair(day=DAY, hour=13, **overrides):
    defaults = {
        "day": day, "hour": hour, "morning_mm": 0.2, "forecast_mm": 0.5,
        "actual": (25., 75.), "chronos": (20., 80.), "calibrated": (30., 70.),
        "combined": (40., 60.), "forecast_only": (50., 50.), "morning_forecast": (60., 40.),
    }
    return Pair(**(defaults | overrides))


def test_split_includes_only_named_periods():
    start, cutoff = route_share.FIT
    first_test, last_test = route_share.TEST
    days = [start - timedelta(days=1), start, cutoff, first_test, last_test, last_test + timedelta(days=1)]
    training, evaluation = route_share.split([pair(day) for day in days])
    assert [row.day for row in training] == [start, cutoff]
    assert [row.day for row in evaluation] == [first_test, last_test]


@pytest.mark.parametrize("days", [[], [route_share.FIT[0]], [route_share.TEST[1]]])
def test_split_requires_both_periods(days):
    with pytest.raises(ValueError, match="Both training and evaluation"):
        route_share.split([pair(day) for day in days])


def test_features_only_use_current_day_forecasts_and_known_inputs():
    row = pair()
    weather = {
        (DAY, 13): 0.5, (DAY, 14): None, (DAY, 15): 0.,
        (DAY - timedelta(days=1), 23): 20.,
        (DAY + timedelta(days=1), 14): 40.,
    }
    feature = route_share.features(row, weather)
    assert set(feature) == set(route_share.FEATURES["context"])
    assert (feature["hour"], feature["weekday"], feature["weekend"]) == (13, 0, 0)
    assert feature["chronos_share"] == pytest.approx(0.2)
    assert feature["chronos_sum"] == 100.
    assert (feature["morning_mm"], feature["forecast_mm"]) == (0.2, 0.5)
    assert (feature["prev2"], feature["prev1"], feature["next1"], feature["next2"]) == (None, None, None, 0.)
    assert (feature["wet_hours"], feature["sum_mm"]) == (1, 0.5)
    changed = replace(row, actual=(990., 10.), combined=(1., 99.), morning_forecast=(2., 98.))
    assert route_share.features(changed, weather) == feature
    assert set(route_share.FEATURES["no_weather"]).isdisjoint(("morning_mm", "forecast_mm", "next1"))


def test_missing_features_remain_unknown_and_current_weather_must_match():
    row = pair(hour=23, morning_mm=None, forecast_mm=None, chronos=(0., 0.))
    feature = route_share.features(row, {(DAY + timedelta(days=1), 13): 2.})
    for name in ("morning_mm", "forecast_mm", "chronos_share", "wet_hours", "sum_mm", "next1", "next2"):
        assert feature[name] is None
    assert feature["chronos_sum"] == 0.
    with pytest.raises(ValueError, match="Weather must agree"):
        route_share.features(row, {(DAY, 23): 0.})


def test_training_medians_and_reference_fallbacks():
    monday = date(2026, 7, 20)
    training = [
        pair(monday, actual=(1., 3.), forecast_mm=0.099),
        pair(monday + timedelta(days=1), actual=(3., 1.), forecast_mm=0.1),
        pair(monday + timedelta(days=2), actual=(1., 1.), forecast_mm=0.5),
        pair(monday + timedelta(days=5), actual=(4., 1.), forecast_mm=None),
    ]
    medians = route_share.medians(training)
    assert medians == pytest.approx({
        (): 0.625, (13, False): 0.5, (13, True): 0.8,
        (13, False, 0): 0.25, (13, False, 1): 0.75, (13, False, 2): 0.5,
    })
    references = route_share.references(pair(forecast_mm=0.25), medians)
    assert references == pytest.approx({
        "typical": 0.5, "rain_band": 0.75, "chronos": 0.2, "morning_forecast": 0.6, "forecast_only": 0.5,
    })
    fallback = route_share.references(pair(hour=22, forecast_mm=None, chronos=(0., 0.)), medians)
    assert fallback["typical"] == fallback["rain_band"] == fallback["chronos"] == 0.625
    weekend = route_share.references(pair(DAY + timedelta(days=5), forecast_mm=1.), medians)
    assert weekend["typical"] == weekend["rain_band"] == 0.8


def test_reporting_tags_distinguish_missing_and_sustained_forecasts():
    august = pair(hour=20)
    assert set(route_share.tags(august, {(DAY, 21): 0.5, (DAY, 22): 1.})) == {
        "all", "early", "aug_sep", "wet", "sustained",
    }
    assert set(route_share.tags(august, {(DAY, 21): 0.5, (DAY + timedelta(days=1), 22): 1.})) == {
        "all", "early", "aug_sep", "wet",
    }
    october = pair(date(2026, 10, 1), 21, forecast_mm=0.)
    assert set(route_share.tags(october, {})) == {"all", "late", "oct_dec", "low"}
    assert set(route_share.tags(replace(october, forecast_mm=None), {})) == {"all", "late", "oct_dec", "unknown"}


@pytest.mark.parametrize("fraction", [0., 0.075, 0.5, 1.])
def test_allocate_preserves_forecast_total(fraction):
    underpass, marier = route_share.allocate((65., 120.), fraction)
    assert underpass == pytest.approx(185. * fraction)
    assert underpass + marier == pytest.approx(185.)
    assert route_share.allocate((0., 0.), fraction) == (0., 0.)


def test_summary_weights_slots_and_resamples_complete_paired_days():
    records = []
    for row, context in [
        (pair(morning_forecast=(100., 100.)), 0.25),
        (pair(hour=14, actual=(75., 25.), morning_forecast=(100., 100.)), 0.75),
        (pair(DAY + timedelta(days=1), actual=(50., 50.), morning_forecast=(20., 30.)), 0.6),
    ]:
        records.append((row, dict.fromkeys(route_share.MODELS, 0.5) | {"context": context}))

    result = route_share.summary(records)
    assert (result["days"], result["slots"]) == (2, 3)
    assert result["mae_pp"]["no_weather"] == pytest.approx(50 / 3)
    assert result["mae_pp"]["context"] == pytest.approx(10 / 3)
    assert result["gain_ci95_pp"]["no_weather"] == pytest.approx([-10, 25])
    assert result["count_mae"]["morning_forecast"] == pytest.approx([130 / 3, 120 / 3])
    assert result["count_mae"]["context"] == pytest.approx([120 / 3, 130 / 3])
    assert route_share.summary(records[:2])["gain_ci95_pp"]["no_weather"] is None
    assert route_share.summary([]) == {"days": 0, "slots": 0}


def test_replay_writes_predictions_and_input_hash_with_injected_estimator(tmp_path, monkeypatch):
    source = tmp_path / "source.csv"
    train_date = route_share.FIT[0]
    with source.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=("date", "location_id", "hour", "rain_mm", "forecast_mm", *COUNTS))
        writer.writeheader()
        for day in (train_date, DAY):
            for site, count in (("08", 10), ("11", 30)):
                writer.writerow({
                    "date": day, "location_id": site, "hour": 13, "rain_mm": 0., "forecast_mm": 1.,
                    **dict.fromkeys(COUNTS, count),
                })

    def mock_fit(train, test, weather, out):
        assert [row.day for row in train] == [train_date]
        assert [row.day for row in test] == [DAY]
        assert weather[DAY, 13] == 1.
        assert out.is_dir()
        return [dict.fromkeys(route_share.MODELS, 0.5)], {"estimator": "test"}

    monkeypatch.setattr(route_share, "fit_predict", mock_fit)
    out = tmp_path / "report"
    route_share.replay([source], out)
    report = json.loads((out / "metrics.json").read_text())
    assert report["all"]["mae_pp"]["context"] == 25.
    assert report["wet"]["slots"] == 1
    assert report["unknown"] == {"days": 0, "slots": 0}
    manifest = json.loads((out / "manifest.json").read_text())
    assert manifest["inputs"] == [sha256(source.read_bytes()).hexdigest()]
    assert manifest["train_slots"] == 1
    with (out / "predictions.csv").open(newline="") as stream:
        row, = csv.DictReader(stream)
    assert (float(row["actual_share"]), float(row["new_08"]), float(row["new_11"])) == (0.25, 20., 20.)
    with pytest.raises(FileExistsError):
        route_share.replay([source], out)
