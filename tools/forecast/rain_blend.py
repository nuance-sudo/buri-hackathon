"""Combine frozen Chronos predictions and rolling tree forecasts on the same grid."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

from .rain_model import KEYS, LABEL_DELAY, parse_day, parse_input, read_rain, sha256

CANDIDATES = [
    "reference", "improved_mix", "weather_mix", "weather_75",
    "weather_only", "calibrated", "combined",
]


def forecast_bins(frame: pd.DataFrame, rain: np.ndarray) -> pd.Series:
    score = pd.Series(rain, index=frame.index)
    # Keep the three-hour window inside the same forecast run at day boundaries.
    groups = score.groupby([frame.date, frame.location_id])
    smoothed = (groups.shift(1).fillna(score) + 2 * score + groups.shift(-1).fillna(score)) / 4
    return pd.cut(smoothed, [-1, .05, .3, .7, 1], labels=False)


def calibration_history(frame: pd.DataFrame, rain: np.ndarray) -> pd.DataFrame:
    history = frame.groupby(["location_id", "hour"]).actual
    weeks = pd.concat([history.shift(7 * k) for k in range(1, 9)], axis=1)
    typical = weeks.median(axis=1).where(weeks.count(axis=1) >= 4)
    ratios = (frame.actual + 10) / (typical + 10)
    data = frame[["date", "location_id", "hour"]].assign(bin=forecast_bins(frame, rain), ratio=ratios)
    return data.loc[(data.hour >= 5) & data.bin.notna()]


def calibration_factors(data: pd.DataFrame) -> pd.Series:
    stats = data.groupby(["location_id", "bin"]).ratio.agg(["median", "count"])
    # Shrink sparse cells toward no change, with the weight of 32 observations.
    weight = stats["count"] / (stats["count"] + 32)
    return (1 + (stats["median"] - 1) * weight).clip(.4, 2.).rename("factor")


def factors(frame: pd.DataFrame, rain: np.ndarray, start: pd.Timestamp) -> pd.Series:
    """Estimate each camera's response from historical forecast bins through D-2."""
    data = calibration_history(frame, rain)
    adjustment = pd.Series(1., index=frame.index)
    for day, today in data.loc[data.date >= start].groupby("date"):
        known = data.loc[data.date <= day - pd.Timedelta(days=LABEL_DELAY)]
        adjustment.loc[today.index] = today.join(
            calibration_factors(known), on=["location_id", "bin"],
        ).factor.fillna(1.)
    return adjustment


def combine(frame, rain, trees, chronos):
    grid = trees[KEYS]
    if grid.empty:
        raise ValueError("Empty prediction grid")
    dates = pd.date_range(grid.date.min(), grid.date.max())
    expected = frame.loc[frame.date.isin(dates), KEYS]
    if (len(dates) != grid.date.nunique()
            or not expected.reset_index(drop=True).equals(grid.reset_index(drop=True))):
        raise ValueError("Need a complete sorted prediction grid matching the input")
    result = trees.merge(chronos[KEYS + ["chronos"]], on=KEYS, how="left", validate="1:1", indicator=True)
    if (result["_merge"] != "both").any():
        raise ValueError("Missing Chronos key")
    # An explicit null denotes a camera with no usable history. Preserve it
    # in blends so common-set evaluation cannot silently substitute a tree.
    base = result[["baseline", "improved", "weather"]].to_numpy(dtype=float)
    if not np.isfinite(base).all() or (base < 0).any():
        raise ValueError("Invalid tree prediction")
    observed = result.chronos.dropna().to_numpy(dtype=float)
    if not np.isfinite(observed).all() or (observed < 0).any():
        raise ValueError("Invalid Chronos prediction")
    multiplier = factors(frame, rain, dates[0]).loc[expected.index].to_numpy()
    result["reference"] = (result.chronos + result.baseline) / 2
    result["improved_mix"] = (result.chronos + result.improved) / 2
    result["weather_mix"] = (result.chronos + result.weather) / 2
    result["weather_75"] = (result.chronos + 3 * result.weather) / 4
    result["weather_only"] = result.weather
    result["calibrated"] = result.reference * multiplier
    result["combined"] = (result.calibrated + result.weather) / 2
    return result[KEYS + ["chronos", *CANDIDATES]]


def comparison(frame, predictions, select_until, validate_until):
    """Select by MAE before inspecting later scores. Compare on prior-study support."""
    if not predictions.date.min() <= select_until < validate_until < predictions.date.max():
        raise ValueError("Provide ordered cutoffs inside the forecast period")
    actual = frame[KEYS + ["actual"]].copy()
    actual["week"] = frame.groupby(["location_id", "hour"]).actual.shift(7)
    joined = predictions.merge(actual, on=KEYS, how="left", validate="1:1")
    common = joined.dropna(subset=["actual", "week", "chronos", *CANDIDATES])
    core = common[common.hour >= 5]
    parts = {
        "selection": core[core.date <= select_until],
        "validation": core[(core.date > select_until) & (core.date <= validate_until)],
        "last": core[core.date > validate_until],
        "night": common[common.hour < 5],
    }

    def metrics(group):
        result = {}
        total = group.actual.sum()
        for name in ["week", "chronos", *CANDIDATES]:
            err = group[name] - group.actual
            result[name] = {
                "mae": float(err.abs().mean()),
                "wape_pct": float(100 * err.abs().sum() / total) if total else None,
                "bias": float(err.mean()),
            }
        return result

    scores = {}
    for label, rows in parts.items():
        if rows.empty:
            if label == "night":
                continue
            raise ValueError(f"No comparable slots in {label}")
        scores[label] = {"n": len(rows), "models": metrics(rows),
                         "sites": {loc: metrics(g) for loc, g in rows.groupby("location_id")}}
    choice = min(CANDIDATES, key=lambda name: scores["selection"]["models"][name]["mae"])
    return {"selected": choice, "select_until": str(select_until.date()),
            "validate_until": str(validate_until.date()), "scores": scores}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("input", "rain", "trees", "chronos", "output"):
        parser.add_argument(f"--{arg}", type=Path, required=True)
    parser.add_argument("--select-until", type=parse_day, default=pd.Timestamp("2026-10-31"))
    parser.add_argument("--validate-until", type=parse_day, default=pd.Timestamp("2026-12-05"))
    args = parser.parse_args()
    receipt = args.rain.with_suffix(".runs.json")
    versions = json.loads(receipt.read_text())
    if versions["sha256"] != sha256(args.rain):
        raise ValueError("Forecast input differs from its run ledger")
    counts = parse_input(args.input)
    forecasts = [pd.read_csv(path, dtype={"location_id": "string"}, parse_dates=["date"])
                 for path in (args.trees, args.chronos)]
    predictions = combine(counts, read_rain(args.rain, counts), *forecasts)
    summary = comparison(counts, predictions, args.select_until, args.validate_until)
    predictions.to_csv(args.output, index=False)
    summary["forecast_mode"] = versions["mode"]
    summary["sha256"] = {name: sha256(getattr(args, name))
                         for name in ("input", "rain", "trees", "chronos", "output")}
    summary["sha256"].update(runs=sha256(receipt), blend=sha256(Path(__file__)))
    args.output.with_suffix(".metrics.json").write_text(json.dumps(summary, allow_nan=False, indent=2) + "\n")
