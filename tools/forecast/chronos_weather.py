"""Forecast all active sites jointly using the rain information available at issue time."""
from bisect import bisect_left
from datetime import date, timedelta
import json
import math
from pathlib import Path
import sys

from .chronos import CONTEXT_DAYS, SMALL_REVISION, load_pipeline

VERSION = "toyama-chronos-weather-v2"
LEGACY = "toyama-rain-combined-v1"
HOURS = 24
HORIZON = 48


def grid(values, length=HOURS, *, allow_negative=False):
    if not isinstance(values, list) or len(values) != length or any(
        x is not None and (type(x) not in (int, float) or not math.isfinite(x) or (x < 0 and not allow_negative))
        for x in values
    ):
        raise ValueError("Invalid hourly values")
    return values


def rain_score(values):
    return [min(1., x) if x is not None else None for x in grid(values)]


def rain_band(rain, hour):
    """Same centered smoothing and right-closed bins as rain_blend.forecast_bins."""
    mm = rain[hour]
    left = rain[hour - 1] if hour and rain[hour - 1] is not None else mm
    right = rain[hour + 1] if hour < 23 and rain[hour + 1] is not None else mm
    return str(bisect_left((.05, .3, .7), (left + 2 * mm + right) / 4))


def covariates(bundle, target, history, rain):
    # D-29..D-2 aligns with the counts. The first 24 future hours bridge D-1.
    holidays = {date.fromisoformat(day) for day in bundle["holidays"]}
    frozen = bundle["rain_history"]
    if any(day > bundle["training_cutoff"] for day in frozen):
        raise ValueError("Frozen forecasts exceed the calibration cutoff")
    result = {"dow": [], "off": [], "rain": []}
    for lag in range(CONTEXT_DAYS + 1, -1, -1):
        day = target - timedelta(days=lag)
        key = day.isoformat()
        values = history.get(key, frozen.get(key, [None] * HOURS))
        result["dow"].extend([day.weekday()] * HOURS)
        result["off"].extend([int(day.weekday() >= 5 or day in holidays)] * HOURS)
        result["rain"].extend(rain_score(values) if lag else rain)
    return result


def joint_medians(contexts, features):
    import numpy as np
    import torch

    model, _ = load_pipeline(SMALL_REVISION)
    request = {
        "target": np.asarray(contexts, dtype=np.float32),
        "past_covariates": {k: np.asarray(v[:-HORIZON], dtype=np.float32) for k, v in features.items()},
        "future_covariates": {k: np.asarray(v[-HORIZON:], dtype=np.float32) for k, v in features.items()},
    }
    # One multivariate sample, not separate univariate samples sharing a batch.
    with torch.inference_mode():
        output, = model.predict([request], prediction_length=HORIZON, cross_learning=False,
                                context_upsampling=False, snap_integers=False)
    if output.shape != (len(contexts), len(model.quantiles), HORIZON):
        raise ValueError("Unexpected joint prediction grid")
    return output[:, model.quantiles.index(.5), -HOURS:].tolist()


def predict(bundle, payload, infer=joint_medians):
    day = payload["day"]
    target = date.fromisoformat(day)
    if (bundle["version"] not in (VERSION, LEGACY) or day != target.isoformat()
            or not date.fromisoformat(bundle["first"]) <= target <= date.fromisoformat(bundle["last"])
            or date.fromisoformat(bundle["training_cutoff"]) > target - timedelta(days=2)):
        raise ValueError("Unexpected calibration version or target outside the allowed period")
    sites = bundle["sites"]
    if (not sites or sorted(payload["contexts"]) != sorted(sites)
            or sorted(payload["chronos"]) != sorted(sites)):
        raise ValueError("Calibration and prediction sites differ")
    rain = rain_score(payload["rain"])
    result = {site: grid(payload["chronos"][site]).copy() for site in sites}
    active = {}
    for site in sites:
        counts = grid(payload["contexts"][site], CONTEXT_DAYS * HOURS)
        if any(x is not None for x in counts):
            active[site] = counts
        elif any(x is not None for x in result[site]):
            raise ValueError("Baseline prediction without any history")
    if not active or all(x is None for x in rain[5:]):
        return result
    features = covariates(bundle, target, payload.get("history", {}), rain)
    predictions = infer(list(active.values()), features)
    for site, values in zip(active, predictions, strict=True):
        factors = bundle["factors"][site]
        for hour, count in enumerate(grid(values, allow_negative=True)):
            if hour < 5 or rain[hour] is None or result[site][hour] is None:
                continue
            factor = factors.get(rain_band(rain, hour), 1.)
            if count is None or type(factor) not in (int, float) or not .4 <= factor <= 2.:
                raise ValueError("Invalid joint prediction or site correction")
            # Match the univariate pipeline and replay for near-zero medians.
            result[site][hour] = max(0., count) * factor
    return result


if __name__ == "__main__":
    bundle = json.loads(Path(sys.argv[1]).read_bytes())
    json.dump(predict(bundle, json.load(sys.stdin)), sys.stdout, allow_nan=False)
