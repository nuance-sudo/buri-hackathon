"""Apply frozen daily corrections to a replay, without publishing or backdating forecasts."""
import json
import math
import sys
from datetime import date, timedelta
from pathlib import Path

from . import rain_daily, snow_adjust, snow_live


def hourly(values):
    if not isinstance(values, list) or len(values) != 24:
        raise ValueError("Expected 24 JST weather slots")
    for value in values:
        if value is not None and (type(value) not in (int, float) or not math.isfinite(value) or value < 0):
            raise ValueError("Invalid weather measurement")
    return values


def replay(payloads, inputs, blend, snow):
    cutoff = date.fromisoformat(snow["training_cutoff"])
    if (snow["version"] != snow_live.VERSION or date.fromisoformat(snow["latest_training_observation"]) > cutoff
            or snow["sites"] != list(snow_live.SITE_IDS) or blend["sites"] != snow["sites"]):
        raise ValueError("Incorrect model or location grid")
    for field in ("count_history", "rain_history"):
        if max(blend[field]) > blend["training_cutoff"]:
            raise ValueError("History beyond model cutoff")
    history = {}
    for key, data in inputs.items():
        if any(value is not None for value in hourly(data["rain"])):
            previous = (date.fromisoformat(key) - timedelta(days=1)).isoformat()
            if data["run_utc"] not in [previous + "T" + hh + ":00" for hh in ("00", "03", "06")]:
                raise ValueError("Expected a prior-day MSM run")
            history[key] = data["rain"]
    results = {}
    for payload in sorted(payloads, key=lambda row: row["day"]):
        day = payload["day"]
        target = date.fromisoformat(day)
        if max(cutoff, date.fromisoformat(blend["training_cutoff"])) > target - timedelta(days=2):
            raise ValueError("Training includes unavailable days")
        met = inputs[day]
        rain = hourly(met["rain"])
        depth = met["previous_depth_cm"]
        if depth is not None and (type(depth) not in (float, int) or not math.isfinite(depth) or depth < 0):
            raise ValueError("Invalid snow depth")
        classes = [snow_adjust.weather_class(mm, cm, depth) for mm, cm in zip(
            hourly(met["forecast_mm_smoothed"]), hourly(met["forecast_snow_cm_smoothed"]), strict=True)]
        prior = {d: values for d, values in history.items() if date.fromisoformat(d) <= target - timedelta(days=2)}
        counts = rain_daily.predict(blend, {**payload, "rain": rain, "history": prior})
        changed = 0
        for site, values in counts.items():
            for h, (band, group) in enumerate(classes):
                if h >= 5 and rain[h] is not None and values[h] is not None:
                    factor = snow_live.snow_multiplier(snow, site, band, group, h)
                    changed += int(factor != 1)
                    values[h] *= factor
        results[day] = {"rain": rain, "values": counts, "snow_adjustments": changed}
    return results


if __name__ == "__main__":
    models = [json.loads(Path(path).read_bytes()) for path in sys.argv[1:]]
    print(json.dumps(replay(json.load(sys.stdin), *models), allow_nan=False))
