"""Fit weather correction strengths on winter and apply them to later dates."""

import argparse
from collections import defaultdict
import csv
from dataclasses import dataclass, field
from datetime import date
import math
from pathlib import Path

from .afternoon import MODELS, PARENTS
from .morning_weather import EVALUATIONS


FIT_FROM, FIT_THROUGH = EVALUATIONS["winter"]
PRIOR_DAYS = 60
ALPHAS = (0., 0.25, 0.5, 0.75, 1., 1.25)
METHODS = tuple(PARENTS)
ADDED_FIELDS = tuple(f"{prefix}_{method}" for prefix in ("site", "global") for method in METHODS)
REQUIRED_FIELDS = {"period", "date", "location_id", "hour", "rain_mm", "forecast_mm", "actual", *MODELS}
WEIGHT_FIELDS = ("location_id", "model", "training_days", "training_slots", "selected_alpha", "alpha")


@dataclass(frozen=True)
class Forecast:
    fields: dict[str, str]
    day: date
    location: str
    hour: int
    has_weather: bool
    actual: float
    calibrated: float
    weather: dict[str, float]


def number(fields, column, *, optional=False):
    text = fields[column]
    if optional and text == "":
        return None
    value = float(text)
    if not math.isfinite(value) or value < 0:
        raise ValueError(f"Invalid {column}: {text!r}")
    return value


def read_inputs(paths):
    header = None
    rows = []
    seen = set()
    for path in paths:
        with path.open(encoding="utf-8-sig", newline="") as stream:
            source = csv.DictReader(stream)
            columns = source.fieldnames or []
            if (len(columns) != len(set(columns)) or "" in columns or not REQUIRED_FIELDS <= set(columns)
                    or set(ADDED_FIELDS) & set(columns) or (header is not None and set(header) != set(columns))):
                raise ValueError(f"Invalid or inconsistent forecast columns: {path}")
            if header is None:
                header = columns
            for fields in source:
                try:
                    if None in fields or None in fields.values():
                        raise ValueError("Incorrect column count")
                    day = date.fromisoformat(fields["date"])
                    location = fields["location_id"]
                    hour = int(fields["hour"])
                    if (not fields["period"].strip() or not location or location != location.strip()
                            or location == "all" or not 13 <= hour <= 23):
                        raise ValueError("Invalid period, location or hour")
                    key = (day, location, hour)
                    if key in seen:
                        raise ValueError(f"Duplicate forecast slot: {key}")
                    seen.add(key)
                    weather = number(fields, "forecast_mm", optional=True)
                    number(fields, "rain_mm", optional=True)
                    actual = number(fields, "actual")
                    models = {name: number(fields, name) for name in MODELS}
                    rows.append(Forecast(fields, day, location, hour, weather is not None, actual,
                                         models["calibrated"], {name: models[name] for name in METHODS}))
                except ValueError as error:
                    raise ValueError(f"{path}:{source.line_num}: {error}") from error
    if header is None:
        raise ValueError("At least one forecast CSV is required")
    return header, rows


def apply_alpha(calibrated, corrected, alpha):
    """Scale the weather correction and keep the predicted count nonnegative."""
    if alpha == 1:
        return corrected
    prediction = max(0., calibrated + alpha * (corrected - calibrated))
    if not math.isfinite(prediction):
        raise ValueError("Adjusted forecast is outside the finite numeric range")
    return prediction


@dataclass
class Fit:
    days: set[date] = field(default_factory=set)
    slots: int = 0
    losses: dict[str, list[float]] = field(default_factory=lambda: {name: [0.] * len(ALPHAS) for name in METHODS})

    def update(self, row):
        self.days.add(row.day)
        self.slots += 1
        for method, losses in self.losses.items():
            for i, alpha in enumerate(ALPHAS):
                predicted = apply_alpha(row.calibrated, row.weather[method], alpha)
                losses[i] += abs(row.actual - predicted)

    def weights(self, shrink):
        for method, losses in self.losses.items():
            if any(not math.isfinite(loss) for loss in losses):
                raise ValueError("Training error is outside the finite numeric range")
            # Each candidate has identical training slots, so absolute error sums rank like MAE.
            index = min(range(len(ALPHAS)), key=lambda i: (losses[i], abs(ALPHAS[i] - 1), ALPHAS[i]))
            selected = ALPHAS[index]
            alpha = 1 + (selected - 1) * len(self.days) / (len(self.days) + PRIOR_DAYS) if shrink else selected
            yield method, len(self.days), self.slots, selected, alpha


def fit(rows):
    locations = defaultdict(Fit)
    overall = Fit()
    for row in rows:
        site = locations[row.location]
        if FIT_FROM <= row.day <= FIT_THROUGH and row.has_weather:
            site.update(row)
            overall.update(row)
    yield from (("all", *weight) for weight in overall.weights(shrink=False))
    for location, site in sorted(locations.items()):
        yield from ((location, *weight) for weight in site.weights(shrink=True))


def run(inputs, destination):
    if destination.exists():
        raise FileExistsError(destination)
    header, rows = read_inputs(inputs)
    weights = list(fit(rows))
    strengths = {(location, method): alpha for location, method, _, _, _, alpha in weights}
    forecasts = []
    for row in rows:
        if row.day <= FIT_THROUGH:
            continue
        values = row.fields.copy()
        for prefix, site in (("site", row.location), ("global", "all")):
            for method, corrected in row.weather.items():
                alpha = strengths[site, method] if row.has_weather else 1.
                values[f"{prefix}_{method}"] = apply_alpha(row.calibrated, corrected, alpha)
        forecasts.append(values)
    destination.mkdir(parents=True, exist_ok=False)
    with (destination / "weights.csv").open("x", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(WEIGHT_FIELDS)
        writer.writerows(weights)
    with (destination / "forecasts.csv").open("x", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=[*header, *ADDED_FIELDS])
        writer.writeheader()
        writer.writerows(forecasts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", nargs="+", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    run(args.input, args.output)


if __name__ == "__main__":
    main()
