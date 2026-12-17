"""Roll next-day LightGBM forecasts against a frozen, as-of weather input."""

from __future__ import annotations

import argparse
from datetime import date
from hashlib import file_digest
import json
import os
from pathlib import Path
import platform
from time import perf_counter
import warnings

import numpy as np
import pandas as pd

FIT_STEP = 7
PROFILE_DAYS = 42
RAIN_THRESHOLD = 0.5
LABEL_DELAY = 2
KEYS = ["date", "location_id", "hour"]
INPUT_COLUMNS = [*KEYS, "actual", "holiday", "year_lag"]
CATEGORIES = ["location_id", "hour", "day_of_week", "month"]
LAGS = [2, 7, 14, 21, 28]
WEEKLY_LAGS = [7, 14, 21, 28]
ROUNDS = 160
PARAMS = {
    "objective": "regression_l1",
    "metric": "l1",
    "device_type": "cpu",
    "deterministic": True,
    "force_col_wise": True,
    "num_threads": 1,
    "seed": 27,
    "data_random_seed": 27,
    "feature_fraction_seed": 27,
    "bagging_seed": 27,
    "extra_seed": 27,
    "learning_rate": 0.06,
    "num_leaves": 31,
    "max_depth": 7,
    "min_data_in_leaf": 96,
    "lambda_l2": 12.0,
    "max_bin": 127,
    "feature_fraction": 1.0,
    "bagging_fraction": 1.0,
    "bagging_freq": 0,
    "cat_smooth": 20.0,
    "verbosity": -1,
}


def parse_input(path: Path) -> pd.DataFrame:
    frame = pd.read_csv(path, dtype={"location_id": "string"}, float_precision="round_trip")
    if list(frame) != INPUT_COLUMNS:
        raise ValueError(f"Unexpected input columns: {list(frame)}")
    frame["date"] = pd.to_datetime(frame["date"], format="%Y-%m-%d", errors="raise")
    if frame.empty or frame[KEYS].isna().any().any():
        raise ValueError("Input needs at least one complete date with nonmissing keys")
    expected = pd.MultiIndex.from_product(
        [pd.date_range(frame["date"].min(), frame["date"].max()),
         sorted(frame["location_id"].unique()), range(24)],
        names=KEYS,
    )
    frame = frame.sort_values(KEYS, ignore_index=True)
    if not all(np.array_equal(frame[key].to_numpy(), expected.get_level_values(key).to_numpy()) for key in KEYS):
        raise ValueError("Expected exactly one row for every date, site and hour in the declared input interval")
    if not frame["holiday"].isin([0, 1]).all() or frame.groupby("date")["holiday"].nunique().max() != 1:
        raise ValueError("Expected a single 0/1 public-holiday indicator per date")
    for key in ("actual", "year_lag"):
        present = frame[key].dropna().to_numpy(dtype=np.float64)
        if not (np.isfinite(present) & (present >= 0) & (present == np.floor(present))).all():
            raise ValueError(f"Expected nonnegative integer counts or missing values: {key}")
    return frame


def lag(values: np.ndarray, days: int) -> np.ndarray:
    if days < LABEL_DELAY:
        raise ValueError("Observation lag falls inside the publication delay")
    result = np.full(values.shape, np.nan, dtype=np.float64)
    result[days:] = values[:-days]
    return result


def mean_and_count(values: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    count = np.isfinite(values).sum(axis=0)
    total = np.nansum(values, axis=0)
    average = np.divide(total, count, out=np.full(total.shape, np.nan), where=count > 0)
    return average, count


def median(values: np.ndarray) -> np.ndarray:
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="All-NaN slice encountered", category=RuntimeWarning)
        return np.nanmedian(values, axis=0)


def day_off(holiday: pd.Series, dates: pd.DatetimeIndex) -> np.ndarray:
    values = holiday.reindex(dates).to_numpy(dtype=np.float64)
    return np.where(dates.dayofweek >= 5, 1.0, values)


def add_calendar(features: pd.DataFrame, daily: pd.Series, dates: pd.DatetimeIndex, rows_per_day: int) -> None:
    # Future national holidays are calendrical inputs known at issuance. The input is
    # bounded, so an out-of-range weekday has unknown holiday status.
    offsets = {shift: day_off(daily, dates + pd.Timedelta(days=shift)) for shift in (-2, -1, 0, 1, 2)}
    off = offsets[0]
    calendar = {
        "public_holiday": daily.to_numpy(),
        "day_off": off,
        "previous_day_off": offsets[-1],
        "next_day_off": offsets[1],
        "two_days_before_off": offsets[-2],
        "two_days_after_off": offsets[2],
        "consecutive_off_before": np.minimum(off, offsets[-1]),
        "consecutive_off_after": np.minimum(off, offsets[1]),
        "between_days_off": offsets[-1] * (1 - off) * offsets[1],
    }
    for key, values in calendar.items():
        features[key] = np.repeat(values, rows_per_day)


def baseline_features(frame: pd.DataFrame) -> pd.DataFrame:
    """Use a sorted daily grid. Cutoffs apply separately to every row's target date."""
    dates = pd.DatetimeIndex(frame["date"].drop_duplicates())
    sites = frame["location_id"].nunique()
    rows_per_day = sites * 24
    actual = frame["actual"].to_numpy(dtype=np.float64).reshape(len(dates), sites, 24)
    features = pd.DataFrame({
        "location_id": pd.Categorical(frame["location_id"]),
        "hour": pd.Categorical(frame["hour"], categories=range(24)),
        "day_of_week": pd.Categorical(frame["date"].dt.dayofweek, categories=range(7)),
        "month": pd.Categorical(frame["date"].dt.month, categories=range(1, 13)),
    })
    for d in LAGS:
        features[f"lag_d{d}"] = lag(actual, d).ravel()
    weekly = np.stack([lag(actual, d) for d in WEEKLY_LAGS])
    average, count = mean_and_count(weekly)
    features["same_weekday_4_mean"] = average.ravel()
    features["same_weekday_4_median"] = median(weekly).ravel()
    features["same_weekday_4_count"] = count.ravel()

    for length in (7, 14):
        recent = np.stack([lag(actual, d) for d in range(LABEL_DELAY, LABEL_DELAY + length)])
        average, count = mean_and_count(recent)
        features[f"same_hour_recent_{length}_mean"] = average.ravel()
        features[f"same_hour_recent_{length}_count"] = count.ravel()
        if length == 7:
            features["same_hour_recent_7_median"] = median(recent).ravel()

    # Give the model a scale for recent activity at each site, including
    # hours with no recent same-hour reading.
    daily_core, _ = mean_and_count(np.moveaxis(actual[:, :, 5:], 2, 0))
    last_week = np.stack([lag(daily_core, d) for d in range(LABEL_DELAY, LABEL_DELAY + 7)])
    mean, count = mean_and_count(last_week)
    features["daytime_d2_mean"] = np.repeat(lag(daily_core, LABEL_DELAY).ravel(), 24)
    features["daytime_recent_7_mean"] = np.repeat(mean.ravel(), 24)
    features["daytime_recent_7_count"] = np.repeat(count.ravel(), 24)

    official_holidays = frame.groupby("date", sort=True)["holiday"].first()
    add_calendar(features, official_holidays, dates, rows_per_day)
    features["year_lag"] = frame["year_lag"].to_numpy(dtype=np.float64)
    return features


def read_rain(path: Path, frame: pd.DataFrame) -> np.ndarray:
    """Read day/hour scores selected for the D-1 forecast cutoff by the caller."""
    rain = pd.read_csv(path, float_precision="round_trip")
    if list(rain) != ["date", "hour", "rain"]:
        raise ValueError("Rain CSV columns must be date,hour,rain")
    rain["date"] = pd.to_datetime(rain["date"], format="%Y-%m-%d", errors="raise")
    rain["rain"] = pd.to_numeric(rain["rain"], errors="raise")
    if rain["date"].isna().any() or not rain["hour"].isin(range(24)).all():
        raise ValueError("Rain CSV needs a date and JST hour 0–23 on every row")
    if rain.duplicated(["date", "hour"]).any() or not rain["rain"].dropna().between(0, 1).all():
        raise ValueError("Need unique date/hour rain scores from 0 to 1, or gaps")
    rows = pd.MultiIndex.from_frame(frame[["date", "hour"]])
    return rain.set_index(["date", "hour"])["rain"].reindex(rows).to_numpy(dtype=float)


def improved_features(
    frame: pd.DataFrame, features: pd.DataFrame, rain: np.ndarray | None,
) -> tuple[pd.DataFrame, pd.DataFrame | None, np.ndarray, np.ndarray]:
    """Add profiles that use only observations through D-2."""
    improved = features.copy()
    shape = (frame["date"].nunique(), frame["location_id"].nunique(), 24)
    actual = frame["actual"].to_numpy(dtype=float).reshape(shape)
    dayoff = features["day_off"].to_numpy().reshape(shape)[:, :1, :1]
    past_days = range(LABEL_DELAY, LABEL_DELAY + PROFILE_DAYS)
    recent = np.stack([
        np.where(lag(dayoff, d) == dayoff, lag(actual, d), np.nan) for d in past_days
    ])
    profile = median(recent).ravel()
    improved["similar_day_median"] = profile
    improved["similar_day_count"] = np.isfinite(recent).sum(axis=0).ravel()

    # The profile provides a local level. The scale is known at issuance and limits
    # the impact of very different count ranges across cameras.
    level = np.nan_to_num(profile, nan=0.0)
    scale = np.maximum(10.0, np.nan_to_num(features["daytime_recent_7_mean"].to_numpy(), nan=0.0))
    for column in ("lag_d2", "lag_d7", "lag_d14", "lag_d21", "lag_d28", "year_lag"):
        improved[f"{column}_per_scale"] = improved[column].to_numpy() / scale

    weather = None
    if rain is not None:
        weather = improved.copy()
        weather["rain_score"] = rain
        score = rain.reshape(shape)[:, :1, :]
        valid = np.isfinite(score)
        forecast_raining = np.where(valid, (score >= RAIN_THRESHOLD).astype(float), np.nan)
        # No meteorological observations enter these features. Match the forecast
        # class of each earlier target, and retain support counts and daylight scale.
        for wet, name in ((False, "dry"), (True, "wet")):
            history = np.stack([
                np.where(lag(forecast_raining, d) == wet, values, np.nan)
                for d, values in zip(past_days, recent, strict=True)
            ])
            weather[f"{name}_profile_per_scale"] = median(history).ravel() / scale
            weather[f"{name}_profile_count"] = np.isfinite(history).sum(axis=0).ravel()
    return improved, weather, level, scale


def sha256(path: Path) -> str:
    with path.open("rb") as file:
        return file_digest(file, "sha256").hexdigest()


def run(args: argparse.Namespace) -> None:
    import lightgbm as lgb

    started = perf_counter()
    frame = parse_input(args.input)
    dates = frame["date"]
    last = dates.max() if args.end is None else args.end
    if not dates.min() <= args.fit_start <= args.start - pd.Timedelta(days=LABEL_DELAY) < args.start <= last <= dates.max():
        raise ValueError("Training and evaluation dates must be in the input with a two-day label delay")

    baseline = baseline_features(frame)
    rain = read_rain(args.rain, frame) if args.rain else None
    improved, weather, level, scale = improved_features(frame, baseline, rain)
    models = {"baseline": baseline, "improved": improved}
    if weather is not None:
        models["weather"] = weather
    output = frame.loc[dates.between(args.start, last), KEYS].copy()
    for model in models:
        output[model] = np.nan

    actual = frame["actual"].to_numpy(dtype=float)
    available = np.isfinite(actual)
    residual = (actual - level) / scale
    cycles = []
    for update in pd.date_range(args.start, last, freq=f"{FIT_STEP}D"):
        cutoff = update - pd.Timedelta(days=LABEL_DELAY)
        through = min(last, update + pd.Timedelta(days=FIT_STEP - 1))
        train = (dates.between(args.fit_start, cutoff) & available).to_numpy()
        predict = dates.between(update, through).to_numpy()
        if not train.any():
            raise ValueError(f"No valid training labels through {cutoff.date()}")
        cycle = {
            "first_target": str(update.date()),
            "last_target": str(through.date()),
            "latest_allowed_label": str(cutoff.date()),
            "latest_observed_label": str(dates[train].max().date()),
            "training_rows": int(train.sum()),
            "models": {},
        }
        for name, features in models.items():
            tick = perf_counter()
            normalized = name != "baseline"
            if normalized:
                weight = np.sqrt(scale[train])
                weight = weight / weight.mean()
            else:
                weight = None
            train_set = lgb.Dataset(features.loc[train], label=(residual if normalized else actual)[train],
                                    weight=weight, categorical_feature=CATEGORIES)
            booster = lgb.train(PARAMS, train_set, num_boost_round=ROUNDS)
            values = booster.predict(features.loc[predict], num_threads=1)
            if normalized:
                values = values * scale[predict] + level[predict]
            values = np.maximum(0, values)
            if name == "weather":
                missing = ~np.isfinite(rain[predict])
                values[missing] = output.loc[frame.index[predict], "improved"].to_numpy()[missing]
            output.loc[frame.index[predict], name] = values
            cycle["models"][name] = {"seconds": perf_counter() - tick, "trees": booster.num_trees()}
            print(f"{update.date()} {name} {cycle['models'][name]['seconds']:.2f}s", flush=True)
        cycles.append(cycle)

    predicted = output[list(models)].to_numpy(dtype=float)
    if not (np.isfinite(predicted).all() and (predicted >= 0).all()):
        raise RuntimeError("Missing, nonfinite, or negative output predictions")

    temp = args.output.with_suffix(".csv.part")
    output.to_csv(temp, index=False, date_format="%Y-%m-%d", float_format="%.10f")
    os.replace(temp, args.output)
    manifest = args.manifest or args.output.with_suffix(".json")
    record = {
        "version": "toyama-rain-lightgbm-v1",
        "input_sha256": sha256(args.input),
        "rain_sha256": sha256(args.rain) if args.rain else None,
        "implementation_sha256": sha256(Path(__file__)),
        "output_sha256": sha256(args.output),
        "package_versions": {"python": platform.python_version(), "numpy": np.__version__,
                             "lightgbm": lgb.__version__, "pandas": pd.__version__},
        "model_features": {name: list(features) for name, features in models.items()},
        "model_parameters": PARAMS,
        "rounds": ROUNDS,
        "label_delay_days": LABEL_DELAY,
        "fit_start": str(args.fit_start.date()),
        "issue_time_jst": "D-1 21:00",
        "forecast_input": "Caller-selected as-of forecast-only scores in [0, 1]",
        "forecast_rain_threshold": RAIN_THRESHOLD,
        "profile_lookback_days": PROFILE_DAYS,
        "normalized_loss_weight": "square root of scale divided by its training-set mean",
        "output_rows": len(output),
        "output_with_rain": int(np.isfinite(rain[output.index]).sum()) if rain is not None else 0,
        "cycles": cycles,
        "seconds": perf_counter() - started,
    }
    manifest.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")


def parse_day(value: str) -> pd.Timestamp:
    return pd.Timestamp(date.fromisoformat(value))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path,
                        help="Quality-filtered full JST day/location/hour grid")
    parser.add_argument("--rain", type=Path, help="As-of forecast CSV with date,hour,rain")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--manifest", type=Path, help="Defaults to the output path with .json suffix")
    parser.add_argument("--fit-start", default=pd.Timestamp("2026-02-01"), type=parse_day)
    parser.add_argument("--start", default=pd.Timestamp("2026-10-01"), type=parse_day)
    parser.add_argument("--end", type=parse_day, help="Defaults to the last day in the input grid")
    run(parser.parse_args())


if __name__ == "__main__":
    main()
