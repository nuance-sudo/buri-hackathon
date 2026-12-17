"""Legacy LightGBM bundle for reproducing historical backtests only. See chronos_weather for daily use."""

from __future__ import annotations

import argparse
import csv
from datetime import date, datetime, timedelta
import json
import math
from pathlib import Path
import sys

import lightgbm as lgb
import numpy as np
import pandas as pd

from . import rain_blend, rain_model
from .chronos import CONTEXT_DAYS

VERSION = "toyama-rain-combined-v1"
HOURS = 24
LABEL_DELAY = rain_model.LABEL_DELAY
PROFILE_LOOKBACK = rain_model.PROFILE_DAYS + LABEL_DELAY - 1
FIT_START = pd.Timestamp("2026-02-01")
WEEK_YEAR = timedelta(days=364)


def date_key(value: date) -> str:
    return value.isoformat()[:10]


def nullable(values):
    return [float(value) if np.isfinite(value) else None for value in values]


def read_holidays(path: Path) -> set[date]:
    with path.open(encoding="cp932", newline="") as file:
        reader = csv.reader(file, strict=True)
        next(reader)
        return {datetime.strptime(row[0], "%Y/%m/%d").date() for row in reader}


def read_year_lags(flow_path, quality_path, first, last, sites):
    """Read the event archive, applying the current forecast's missing-data rules."""
    with np.load(flow_path, allow_pickle=False) as archive:
        dates = archive["dates"].tolist()
        flow = archive["flow"]
    expected_sites = [f"{i:02d}" for i in range(1, flow.shape[1] + 1)]
    if sites != expected_sites or flow.shape != (len(dates), len(sites), HOURS):
        raise ValueError("Unexpected location or hour axis in the annual flow array")
    if dates != [day.isoformat()[:10] for day in pd.date_range(dates[0], dates[-1])]:
        raise ValueError("Annual flow array needs daily dates in sequence")
    with quality_path.open(encoding="utf-8-sig", newline="") as file:
        invalid = {(row["observed_date_jst"], row["location_id"]) for row in csv.DictReader(file)}
    indices = {day: i for i, day in enumerate(dates)}
    result = {}
    for stamp in pd.date_range(first, last):
        day = date_key(stamp)
        source = date_key(stamp.date() - WEEK_YEAR)
        if source not in indices:
            raise ValueError(f"Missing prior-year flow record for {source}")
        result[day] = {}
        for index, site in enumerate(sites):
            counts = flow[indices[source], index]
            if (source, site) in invalid or not np.any(counts > 0):
                result[day][site] = [None] * HOURS
            else:
                result[day][site] = [int(value) if value >= 0 else None for value in counts]
    return result


def fit_models(frame, rain, cutoff):
    baseline = rain_model.baseline_features(frame)
    _, weather, level, scale = rain_model.improved_features(frame, baseline, rain)
    actual = frame.actual.to_numpy(dtype=float)
    train = (frame.date.between(FIT_START, cutoff) & frame.actual.notna()).to_numpy()
    if not train.any():
        raise ValueError("Missing training labels in the allowed date range")
    weights = np.sqrt(scale[train])
    specs = (
        ("baseline", baseline, actual[train], None),
        ("weather", weather, (actual[train] - level[train]) / scale[train], weights / weights.mean()),
    )
    models = {}
    for name, features, labels, weight in specs:
        training = lgb.Dataset(
            features.loc[train], label=labels, weight=weight, categorical_feature=rain_model.CATEGORIES,
        )
        booster = lgb.train(rain_model.PARAMS, training, num_boost_round=rain_model.ROUNDS)
        models[name] = booster.model_to_string()
        print(f"Fit {name} on {train.sum()} observed slots", file=sys.stderr, flush=True)
    return models


def train(args):
    first, last, cutoff = args.first, args.last, args.cutoff
    if not FIT_START <= cutoff <= first - pd.Timedelta(days=LABEL_DELAY) or first > last:
        raise ValueError("Expected ordered training cutoff and target dates with a two-day label delay")
    if last - pd.Timedelta(days=CONTEXT_DAYS + LABEL_DELAY) > cutoff:
        raise ValueError("Prediction horizon would lack observed slots before the live context begins")
    ledger = json.loads(args.rain_ledger.read_text())
    if ledger["sha256"] != rain_model.sha256(args.rain):
        raise ValueError("Forecast series differs from its version ledger")
    frame = rain_model.parse_input(args.input)
    if cutoff > frame.date.max():
        raise ValueError("Training cutoff is beyond the supplied observation grid")
    # Keep two unlabeled days to construct the same calendar features as in research.
    frame = frame.loc[frame.date <= cutoff].copy()
    holidays = read_holidays(args.holidays)
    train_dates = pd.date_range(frame.date.min(), cutoff + pd.Timedelta(days=2))
    sites = sorted(frame.location_id.unique().tolist())
    tail = make_frame(train_dates[-2:], sites, holidays)
    frame = pd.concat((frame, tail), ignore_index=True)
    rain = rain_model.read_rain(args.rain, frame)
    rain[frame.date > cutoff] = np.nan
    models = fit_models(frame, rain, cutoff)
    observations = rain_blend.calibration_history(frame, rain)
    factors = rain_blend.calibration_factors(observations.loc[observations.date <= cutoff])
    by_site = {
        site: {str(int(band)): float(value) for (location, band), value in factors.dropna().items()
               if location == site}
        for site in sites
    }
    history_start = first - pd.Timedelta(days=PROFILE_LOOKBACK)
    context_tail = frame.loc[frame.date.between(history_start, cutoff)]
    if context_tail.date.min() != history_start:
        raise ValueError("Training input lacks the first target's longer profile window")
    historical_counts = {
        date_key(day): {
            site: nullable(group.actual.to_numpy(dtype=float))
            for site, group in subset.groupby("location_id", sort=True)
        }
        for day, subset in context_tail.groupby("date")
    }
    historical_rain = {
        date_key(day): nullable(rain[subset.index[:HOURS]])
        for day, subset in context_tail.groupby("date")
    }
    bundle = {
        "version": VERSION,
        "first": date_key(first),
        "last": date_key(last),
        "training_cutoff": date_key(cutoff),
        "fit_start": date_key(FIT_START),
        "historical_forecast_mode": ledger["mode"],
        "sites": sites,
        "models": models,
        "factors": by_site,
        "count_history": historical_counts,
        "rain_history": historical_rain,
        "holidays": [day.isoformat() for day in sorted(holidays)
                     if history_start.date() <= day <= last.date() + timedelta(days=2)],
        "year_lag": read_year_lags(args.flow, args.flow_quality, first, last, sites),
        "sources_sha256": {name: rain_model.sha256(getattr(args, name))
                           for name in ("input", "rain", "rain_ledger", "flow", "flow_quality", "holidays")},
        "versions": {"numpy": np.__version__, "pandas": pd.__version__, "lightgbm": lgb.__version__},
    }
    with args.output.open("x", encoding="utf-8") as file:
        json.dump(bundle, file, allow_nan=False, separators=(",", ":"))
        file.write("\n")


def make_frame(dates, sites, holidays):
    grid = pd.MultiIndex.from_product((dates, sites, range(HOURS)), names=rain_model.KEYS)
    frame = grid.to_frame(index=False)
    frame["holiday"] = frame.date.dt.date.isin(holidays).astype(int)
    frame["actual"] = np.nan
    frame["year_lag"] = np.nan
    return frame


def numeric_grid(values, size, label, rain=False):
    """Represent null as missing while preserving valid zero observations."""
    if not isinstance(values, list) or len(values) != size:
        raise ValueError(f"Unexpected length for {label}")
    if any(value is not None and
           (type(value) not in (int, float) or not math.isfinite(value) or value < 0)
           for value in values):
        raise ValueError(f"Invalid value in {label}")
    numbers = np.asarray(values, dtype=float)
    return np.minimum(1., numbers) if rain else numbers


def live_features(bundle, payload):
    target = rain_model.parse_day(payload["day"])
    day = date_key(target)
    sites = bundle["sites"]
    if (bundle["version"] != VERSION or not bundle["first"] <= day <= bundle["last"]
            or target < rain_model.parse_day(bundle["training_cutoff"]) + pd.Timedelta(days=LABEL_DELAY)):
        raise ValueError("Model version or target is outside the declared window")
    if set(payload["contexts"]) != set(sites) or set(payload["chronos"]) != set(sites):
        raise ValueError("Forecast locations differ from the fitted model")
    dates = pd.date_range(target - pd.Timedelta(days=PROFILE_LOOKBACK), target + pd.Timedelta(days=2))
    frame = make_frame(dates, sites, {date.fromisoformat(day) for day in bundle["holidays"]})
    contexts = np.stack([
        numeric_grid(payload["contexts"][site], CONTEXT_DAYS * HOURS, f"context for {site}")
        for site in sites
    ]).reshape(len(sites), CONTEXT_DAYS, HOURS).transpose(1, 0, 2)
    actual = np.full((len(dates), len(sites), HOURS), np.nan)
    # Prefer the live receipt even when it reports a missing value.
    stop = PROFILE_LOOKBACK - LABEL_DELAY + 1
    start = stop - CONTEXT_DAYS
    actual[start:stop] = contexts
    for idx, stamp in enumerate(dates[:start]):
        history = bundle["count_history"].get(date_key(stamp))
        if history is None:
            raise ValueError(f"Model lacks older readings for {date_key(stamp)}")
        actual[idx] = [history[site] for site in sites]
    frame["actual"] = actual.ravel()
    today = frame.date == target
    frame.loc[today, "year_lag"] = np.asarray([
        bundle["year_lag"][day][site] for site in sites
    ], dtype=float).ravel()
    rain_days = np.full((len(dates), HOURS), np.nan)
    for idx, stamp in enumerate(dates[:stop]):
        key = date_key(stamp)
        if key in bundle["rain_history"]:
            rain_days[idx] = bundle["rain_history"][key]
        elif key in payload.get("history", {}):
            rain_days[idx] = numeric_grid(payload["history"][key], HOURS, "archived forecast", rain=True)
    rain_days[PROFILE_LOOKBACK] = numeric_grid(payload["rain"], HOURS, "precipitation forecast", rain=True)
    rain = np.broadcast_to(rain_days[:, np.newaxis, :], actual.shape).ravel()
    return frame, today, rain


def predict(bundle, payload):
    frame, today, rain = live_features(bundle, payload)
    sites = bundle["sites"]
    base = np.concatenate([numeric_grid(payload["chronos"][site], HOURS, f"Chronos for {site}")
                           for site in sites])
    candidates = (frame.loc[today].hour.to_numpy() >= 5) & np.isfinite(rain[today]) & np.isfinite(base)
    if not candidates.any():
        return {site: nullable(values) for site, values in zip(sites, base.reshape(-1, HOURS), strict=True)}
    baseline = rain_model.baseline_features(frame)
    _, weather, level, scale = rain_model.improved_features(frame, baseline, rain)
    target = frame.loc[today]
    indices = target.index[candidates]
    tree_baseline = lgb.Booster(model_str=bundle["models"]["baseline"]).predict(
        baseline.loc[indices], num_threads=1,
    )
    tree_weather = lgb.Booster(model_str=bundle["models"]["weather"]).predict(
        weather.loc[indices], num_threads=1,
    ) * scale[indices] + level[indices]
    bins = rain_blend.forecast_bins(target, rain[today]).loc[indices]
    multiplier = np.array([
        bundle["factors"].get(site, {}).get(str(int(band)), 1.)
        for site, band in zip(target.loc[indices].location_id, bins, strict=True)
    ])
    reference = (base[candidates] + np.maximum(0., tree_baseline)) / 2
    combined = (reference * multiplier + np.maximum(0., tree_weather)) / 2
    if not np.isfinite(combined).all():
        raise ValueError("The rain blend returned nonfinite predictions")
    base[candidates] = combined
    return {site: nullable(values) for site, values in zip(sites, base.reshape(-1, HOURS), strict=True)}


def main():
    argv = sys.argv[1:]
    if argv and argv[0] == "train":
        parser = argparse.ArgumentParser(description="Fit the selected rain blend at a fixed cutoff")
        for name in ("input", "rain", "rain-ledger", "flow", "flow-quality", "holidays", "output"):
            parser.add_argument(f"--{name}", type=Path, required=True)
        for name in ("first", "last", "cutoff"):
            parser.add_argument(f"--{name}", type=rain_model.parse_day, required=True)
        train(parser.parse_args(argv[1:]))
    else:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("model", type=Path)
        args = parser.parse_args(argv)
        json.dump(predict(json.loads(args.model.read_text()), json.load(sys.stdin)), sys.stdout,
                  allow_nan=False)
        print()


if __name__ == "__main__":
    main()
