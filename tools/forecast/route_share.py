"""Replay the aggregate share of counts at Toyama underpass 08 versus surface 11."""
import argparse
from collections import defaultdict
import csv
from datetime import date
import hashlib
import json
import math
from pathlib import Path
import random
from statistics import median

from .route_pairs import load_pairs, share

FIT = (date(2025, 11, 1), date(2026, 7, 31))
TEST = (date(2026, 8, 1), date(2026, 12, 12))
BASE = ("hour", "weekday", "weekend", "month_sin", "month_cos", "chronos_share", "chronos_sum")
LOCAL = BASE + ("morning_mm", "forecast_mm")
FEATURES = {
    "no_weather": BASE,
    "hourly": LOCAL,
    "context": LOCAL + ("prev2", "prev1", "next1", "next2", "wet_hours", "sum_mm"),
}
PARAMS = dict(objective="regression_l1", learning_rate=0.05, num_leaves=9, min_data_in_leaf=30,
              seed=34, num_threads=1, deterministic=True, force_col_wise=True, verbosity=-1)
ROUNDS = 70
REFERENCES = ("chronos", "morning_forecast", "forecast_only", "typical", "rain_band")
MODELS = (*REFERENCES, *FEATURES)


def features(row, weather):
    """Use forecasts from the same fixed run. Keep unavailable edge hours missing."""
    angle = 2 * math.pi * row.day.month / 12
    window = [weather.get((row.day, row.hour + k)) for k in range(-2, 3)]
    if window[2] != row.forecast_mm:
        raise ValueError("Weather must agree with the paired input")
    known = [v for v in window if v is not None]
    return dict(hour=row.hour, weekday=row.day.weekday(), weekend=int(row.day.weekday() >= 5),
                month_sin=math.sin(angle), month_cos=math.cos(angle),
                chronos_share=share(row.chronos), chronos_sum=sum(row.chronos),
                morning_mm=row.morning_mm, forecast_mm=row.forecast_mm,
                prev2=window[0], prev1=window[1], next1=window[3], next2=window[4],
                wet_hours=sum(v >= 0.5 for v in known) if known else None,
                sum_mm=sum(known) if known else None)


def keys(row):
    key = (row.hour, row.day.weekday() >= 5)
    yield ()
    yield key
    if row.forecast_mm is not None:
        yield (*key, 0 if row.forecast_mm < 0.1 else 1 if row.forecast_mm < 0.5 else 2)


def medians(train):
    samples = defaultdict(list)
    for row in train:
        for key in keys(row):
            samples[key].append(share(row.actual))
    return {key: median(group) for key, group in samples.items()}


def references(row, lookup):
    typical = lookup.get((row.hour, row.day.weekday() >= 5), lookup[()])
    estimates = {"typical": typical, "rain_band": lookup.get(list(keys(row))[-1], typical)}
    for name in ("chronos", "morning_forecast", "forecast_only"):
        value = share(getattr(row, name))
        estimates[name] = typical if value is None else value
    return estimates


def split(rows):
    train = [r for r in rows if FIT[0] <= r.day <= FIT[1]]
    test = [r for r in rows if TEST[0] <= r.day <= TEST[1]]
    if not train or not test:
        raise ValueError("Both training and evaluation periods are required")
    return train, test


def fit_predict(train, test, weather, out):
    import lightgbm as lgb
    import numpy as np

    lookup = medians(train)
    predictions = [references(row, lookup) for row in test]
    x_train = [features(r, weather) for r in train]
    x_test = [features(r, weather) for r in test]
    y = [share(r.actual) for r in train]

    def matrix(rows, names):
        return np.array([[r[key] for key in names] for r in rows], dtype=np.float64)

    for name, columns in FEATURES.items():
        dataset = lgb.Dataset(matrix(x_train, columns), label=y, feature_name=list(columns))
        model = lgb.train(PARAMS, dataset, num_boost_round=ROUNDS)
        model.save_model(str(out / f"{name}.txt"))
        values = model.predict(matrix(x_test, columns), num_threads=1)
        for prediction, value in zip(predictions, values, strict=True):
            if not math.isfinite(value):
                raise ValueError("Non-finite predicted share")
            prediction[name] = min(1., max(0., float(value)))
    return predictions, {"lightgbm": lgb.__version__, "numpy": np.__version__}


def allocate(counts, fraction):
    """Keep the predicted total fixed. Never use the observed total."""
    total = sum(counts)
    return total * fraction, total * (1 - fraction)


def summary(records):
    """Resample paired days. Share errors are in percentage points."""
    if not records:
        return {"days": 0, "slots": 0}
    daily = defaultdict(lambda: [0.] * (1 + len(MODELS)))
    counts = {name: [0., 0.] for name in ("morning_forecast", "context")}
    for row, pred in records:
        actual = share(row.actual)
        day = daily[row.day]
        day[0] += 1
        for i, key in enumerate(MODELS, 1):
            day[i] += 100 * abs(pred[key] - actual)
        for key, errors in counts.items():
            totals = row.morning_forecast if key == "morning_forecast" else allocate(row.morning_forecast, pred[key])
            for i in range(2):
                errors[i] += abs(row.actual[i] - totals[i])
    days = [daily[d] for d in sorted(daily)]
    n = len(records)
    mae = {name: sum(d[i] for d in days) / n for i, name in enumerate(MODELS, 1)}
    ref = ("no_weather", "morning_forecast", "hourly", "rain_band")
    draws = {key: [] for key in ref}
    if len(days) > 1:
        rng = random.Random(34)
        for _ in range(2000):
            size, *loss = map(sum, zip(*rng.choices(days, k=len(days))))
            for key in ref:
                draws[key].append((loss[MODELS.index(key)] - loss[MODELS.index("context")]) / size)
    intervals = {}
    for name, values in draws.items():
        values.sort()
        intervals[name] = [values[49], values[1949]] if values else None
    return dict(days=len(days), slots=n, mae_pp=mae, gain_ci95_pp=intervals,
                count_mae={k: [v / n for v in vals] for k, vals in counts.items()})


def tags(row, weather):
    yield "all"
    yield "early" if row.hour <= 20 else "late"
    yield "aug_sep" if row.day.month <= 9 else "oct_dec"
    if row.forecast_mm is None:
        yield "unknown"
    elif row.forecast_mm < 0.5:
        yield "low"
    else:
        yield "wet"
        if all((weather.get((row.day, row.hour + i)) or 0) >= 0.5 for i in (1, 2)):
            yield "sustained"


def replay(paths, out):
    weather = {}
    train, test = split(load_pairs(paths, weather_by_slot=weather))
    out.mkdir(parents=True, exist_ok=False)
    predictions, versions = fit_predict(train, test, weather, out)
    groups = defaultdict(list)
    with (out / "predictions.csv").open("x", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["date", "hour", "morning_mm", "forecast_mm", "actual_08", "actual_11",
                         "actual_share", *MODELS, "previous_08", "previous_11", "new_08", "new_11"])
        for row, pred in zip(test, predictions, strict=True):
            writer.writerow([row.day, row.hour, row.morning_mm, row.forecast_mm, *row.actual,
                             share(row.actual), *(pred[k] for k in MODELS), *row.morning_forecast,
                             *allocate(row.morning_forecast, pred["context"])])
            for tag in tags(row, weather):
                groups[tag].append((row, pred))
    report = {key: summary(groups[key]) for key in (
        "all", "early", "late", "aug_sep", "oct_dec", "wet", "low", "unknown", "sustained")}
    manifest = dict(versions=versions, train_days=len({r.day for r in train}), train_slots=len(train),
                    inputs=[hashlib.sha256(path.read_bytes()).hexdigest() for path in paths],
                    features=FEATURES, params=PARAMS, rounds=ROUNDS)
    for name, data in (("metrics", report), ("manifest", manifest)):
        (out / f"{name}.json").write_text(json.dumps(data, allow_nan=False, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", nargs="+", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    replay(args.input, args.output)
