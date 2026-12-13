"""Compare fixed noon corrections against same-day Chronos forecasts, on common slots."""
from __future__ import annotations

import argparse
import csv
import json
import math
import random
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from statistics import median

from .weather_obs import JST, read_obsdl

TRAIN = (date(2024, 11, 1), date(2025, 3, 31))
EVALUATIONS = {
    "winter": (date(2025, 11, 1), date(2026, 3, 31)),
    "autumn": (date(2026, 10, 1), date(2026, 12, 12)),
}
MODELS = ("chronos", "calibrated", "rain", "snow", "temperature", "combined")
SHRINK = 40


@dataclass(frozen=True)
class Morning:
    rain_mm: float | None = None
    depth_cm: float | None = None
    temp_c: float | None = None

    def groups(self):
        groups = {"calibrated": ()}
        if self.rain_mm is not None:
            groups["rain"] = (self.rain_mm >= 0.5,)
        if self.depth_cm is not None:
            groups["snow"] = (self.depth_cm >= 1,)
        if self.temp_c is not None:
            groups["temperature"] = ("cold" if self.temp_c < 5 else "mild" if self.temp_c < 15 else "warm",)
        if "rain" in groups and "temperature" in groups:
            groups["rain_temp"] = groups["rain"] + groups["temperature"]
            if "snow" in groups:
                groups["combined"] = groups["rain_temp"] + groups["snow"]
        return groups


def mornings(observations):
    """Use only 09/10/11 JST readings. Accumulations end at the observation timestamp."""
    by_day = defaultdict(dict)
    for row in observations:
        instant = datetime.fromisoformat(row["observed_at_jst"])
        if instant.utcoffset() is None or instant.minute or instant.second or instant.microsecond:
            raise ValueError("Expected a timezone-aware hourly observation")
        instant = instant.astimezone(JST)
        if instant.hour not in (9, 10, 11):
            continue
        slots = by_day[instant.date()]
        if instant.hour in slots:
            raise ValueError("Duplicate weather reading")
        slots[instant.hour] = row
    result = {}
    for day, slots in by_day.items():
        rain = [slots.get(h, {}).get("precipitation_mm") for h in (9, 10, 11)]
        at_11 = slots.get(11, {})
        result[day] = Morning(None if None in rain else sum(rain), at_11.get("snow_depth_cm"),
                              at_11.get("temperature_c"))
    return result


@dataclass(frozen=True)
class Slot:
    day: date
    location: str
    hour: int
    actual: float
    chronos: float

    @property
    def period(self):
        return "afternoon" if self.hour < 17 else "evening"


def load_slots(path: Path):
    seen = set()
    with path.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            key = date.fromisoformat(row["date"]), row["location_id"], int(row["hour"])
            if key in seen or not key[1] or not 13 <= key[2] <= 23:
                raise ValueError(f"Invalid or duplicate forecast slot {key}")
            seen.add(key)
            if row["actual"] == "" or row["chronos"] == "":
                continue
            values = float(row["actual"]), float(row["chronos"])
            if any(not math.isfinite(v) or v < 0 for v in values):
                raise ValueError(f"Invalid forecast or actual at {key}")
            yield Slot(*key, *values)


def fit(slots, weather):
    samples = defaultdict(list)
    for row in slots:
        if not TRAIN[0] <= row.day <= TRAIN[1]:
            continue
        for name, bucket in weather.get(row.day, Morning()).groups().items():
            samples[row.location, row.period, name, bucket].append((row.actual + 10) / (row.chronos + 10))
    if not samples:
        raise ValueError("No training observations")
    return {key: (median(values), len(values)) for key, values in samples.items()}


def predict(fitted, location, hour, base, weather):
    if not 13 <= hour <= 23 or not math.isfinite(base) or base < 0:
        raise ValueError("Invalid target hour or baseline")
    period = "afternoon" if hour < 17 else "evening"
    groups = weather.groups()
    center, _ = fitted.get((location, period, "calibrated", ()), (1, 0))
    result = {"chronos": base}
    for name in MODELS[1:]:
        candidates = ("combined", "rain_temp") if name == "combined" else (name,)
        scale = center
        for feature in candidates:
            if feature not in groups:
                continue
            sample = fitted.get((location, period, feature, groups[feature]))
            if sample:
                value, count = sample
                scale = center + (value - center) * count / (count + SHRINK)
                break
        result[name] = max(0.0, (base + 10) * min(1.35, max(0.65, scale)) - 10)
    return result


def summarize(rows, *, models=MODELS, reference="calibrated", candidate="combined"):
    """Pair all models by target. Resample complete days to preserve correlations within a day."""
    daily = defaultdict(lambda: [0, 0., *([0.] * len(models))])
    for row, forecasts in rows:
        sums = daily[row.day]
        sums[0] += 1
        sums[1] += row.actual
        for i, name in enumerate(models, 2):
            sums[i] += abs(forecasts[name] - row.actual)
    if not daily:
        return {"days": 0, "slots": 0}
    totals = [sum(column) for column in zip(*daily.values())]
    count, total = totals[:2]
    scores = {name: {"mae": err / count, "wape": err / total if total else None}
              for name, err in zip(models, totals[2:], strict=True)}
    before, after = models.index(reference) + 2, models.index(candidate) + 2
    pairs = [(v[0], v[before] - v[after]) for _, v in sorted(daily.items())]
    rng = random.Random(28)
    bounds = None
    if len(pairs) >= 2:
        draws = []
        for _ in range(2000):
            n, gains = zip(*rng.choices(pairs, k=len(pairs)))
            draws.append(sum(gains) / sum(n))
        draws.sort()
        bounds = [draws[49], draws[1949]]
    return dict(days=len(pairs), slots=count, models=scores, **{f"gain_vs_{reference}_ci95": bounds},
                improved_days=sum(gain > 0 for _, gain in pairs))


def evaluate(slots, weather, destination):
    fitted = fit(slots, weather)
    groups = defaultdict(list)
    with destination.open("x", newline="", encoding="utf-8") as stream:
        output = csv.writer(stream)
        output.writerow(["period", "date", "location_id", "hour", "rain_mm", "snow_depth_cm",
                         "temperature_c", "actual", *MODELS])
        for row in slots:
            period = next((name for name, (lo, hi) in EVALUATIONS.items() if lo <= row.day <= hi), None)
            if not period:
                continue
            w = weather.get(row.day, Morning())
            preds = predict(fitted, row.location, row.hour, row.chronos, w)
            output.writerow([period, row.day, row.location, row.hour, w.rain_mm, w.depth_cm,
                             w.temp_c, row.actual, *preds.values()])
            tags = ["all", row.period]
            if w.rain_mm is not None and w.rain_mm >= 0.5:
                tags.append("wet")
            if w.depth_cm is not None and w.depth_cm >= 1:
                tags.append("snow_cover")
            if w.rain_mm == 0 and w.depth_cm == 0:
                tags.append("dry_no_snow")
            if w.temp_c is not None and w.temp_c < 5:
                tags.append("cold")
            if "rain_temp" not in w.groups():
                tags.append("missing_rain_or_temp")
            for tag in tags:
                groups[period, tag].append((row, preds))
    return {period: {tag: summarize(groups[period, tag]) for tag in (
        "all", "afternoon", "evening", "wet", "snow_cover", "dry_no_snow", "cold", "missing_rain_or_temp",
    )} for period in EVALUATIONS}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--obsdl", type=Path, nargs="+", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    weather = mornings(row for path in args.obsdl for row in read_obsdl(path))
    slots = list(load_slots(args.input))
    args.output.mkdir(parents=True, exist_ok=False)
    report = evaluate(slots, weather, args.output / "forecasts.csv")
    (args.output / "metrics.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    main()
