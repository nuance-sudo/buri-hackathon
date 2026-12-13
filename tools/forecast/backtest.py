"""Reproducible next-day pedestrian forecasting over a frozen historical snapshot."""

from __future__ import annotations

import argparse
import csv
import glob
import hashlib
import json
import math
import platform
import resource
import sys
import tempfile
from collections import Counter
from collections.abc import Callable, Iterable, Iterator
from dataclasses import asdict, dataclass
from datetime import date, datetime, time, timedelta, timezone
from functools import cache
from pathlib import Path
from time import perf_counter, process_time

JST = timezone(timedelta(hours=9), "JST")
ISSUE_HOUR = 21
RELEASE_HOUR = 12
TRAINING_DAYS = 56
WEEKLY_OFFSETS = (7, 14, 21, 28)
HOURS = range(24)
MODEL_VERSIONS = {
    "prior_week": "prior-week-v1",
    "same_weekday_mean": "same-weekday-four-weeks-v1",
    "lag_blend": "same-weekday-recent-lag-blend-v1",
}
Slot = tuple[str, int]
Predictions = dict[Slot, float | None]


def days(start: date, end: date) -> Iterator[date]:
    for offset in range((end - start).days + 1):
        yield start + timedelta(days=offset)


def release_time(observed_day: date) -> datetime:
    return datetime.combine(observed_day + timedelta(days=1), time(RELEASE_HOUR), JST)


def issue_time(target_day: date) -> datetime:
    return datetime.combine(target_day - timedelta(days=1), time(ISSUE_HOUR), JST)


def is_core(hour: int) -> bool:
    return 5 <= hour <= 23


@dataclass(frozen=True)
class Observation:
    location: str
    day: date
    hour: int
    count: int | None
    quality: str
    core: bool

    @property
    def exclusion(self) -> str | None:
        if self.quality != "ok":
            return self.quality
        if self.count is None:
            return "null_count"
        return None


class Dataset:
    def __init__(self, observations: Iterable[Observation]):
        self._rows: dict[tuple[str, date, int], Observation] = {}
        for row in observations:
            key = (row.location, row.day, row.hour)
            if key in self._rows:
                raise ValueError(f"duplicate observation: {key}")
            if row.hour not in HOURS or row.core != is_core(row.hour):
                raise ValueError(f"invalid JST hour or core flag: {key}")
            if row.count is not None and row.count < 0:
                raise ValueError(f"negative observed count: {key}")
            self._rows[key] = row
        if not self._rows:
            raise ValueError("no observations")
        self.locations = tuple(sorted({row.location for row in self._rows.values()}))
        self.first_day = min(row.day for row in self._rows.values())
        self.last_day = max(row.day for row in self._rows.values())

    def observation(self, location: str, day: date, hour: int) -> Observation | None:
        return self._rows.get((location, day, hour))

    def history(self, as_of: datetime) -> History:
        return History(self, as_of)


class History:
    def __init__(self, dataset: Dataset, as_of: datetime):
        if as_of.utcoffset() is None:
            raise ValueError("as_of requires a timezone")
        candidate = as_of.astimezone(JST).date() - timedelta(days=1)
        self.available_through = candidate if release_time(candidate) <= as_of else candidate - timedelta(days=1)
        self.first_day = dataset.first_day
        self._dataset = dataset

    def count(self, location: str, day: date, hour: int) -> int | None:
        if day > self.available_through:
            return None
        row = self._dataset.observation(location, day, hour)
        return row.count if row is not None and row.exclusion is None else None


Predictor = Callable[[History, date, tuple[str, ...]], Predictions]


@dataclass(frozen=True)
class Config:
    start: date
    final_start: date
    end: date

    def __post_init__(self) -> None:
        if not self.start <= self.final_start <= self.end:
            raise ValueError("require start <= final start <= end")

    def split(self, day: date) -> str:
        return "final" if day >= self.final_start else "validation"


@dataclass
class Score:
    compared: int = 0
    absolute_error: float = 0.0
    error: float = 0.0
    actual_sum: int = 0

    def add(self, actual: int, predicted: float) -> None:
        difference = predicted - actual
        self.compared += 1
        self.absolute_error += abs(difference)
        self.error += difference
        self.actual_sum += actual

    def result(self) -> dict:
        return {
            "compared": self.compared,
            "mae": self.absolute_error / self.compared if self.compared else None,
            "wape": self.absolute_error / self.actual_sum if self.actual_sum else None,
            "bias": self.error / self.compared if self.compared else None,
            "actual_sum": self.actual_sum,
        }


class Evaluation:
    """Use the intersection of all model predictions and eligible labels."""

    def __init__(self, models: Iterable[str]):
        self.scores = {model: Score() for model in models}
        self.exclusions: Counter[str] = Counter()
        self.predicted: Counter[str] = Counter()
        self.usable_labels_predicted: Counter[str] = Counter()
        self.slots = 0
        self.usable_labels = 0

    def add(self, observation: Observation | None, predictions: dict[str, float | None]) -> str | None:
        self.slots += 1
        self.predicted.update(model for model, value in predictions.items() if value is not None)
        if observation is None:
            reason = "absent_slot"
        else:
            reason = observation.exclusion
        if reason is None:
            self.usable_labels += 1
            self.usable_labels_predicted.update(model for model, value in predictions.items() if value is not None)
            if any(value is None for value in predictions.values()):
                reason = "missing_model_prediction"
            else:
                for model, value in predictions.items():
                    self.scores[model].add(observation.count, value)
        if reason is not None:
            self.exclusions[reason] += 1
        return reason

    def result(self) -> dict:
        return {
            "slots": self.slots,
            "usable_labels": self.usable_labels,
            "excluded_by_reason": dict(sorted(self.exclusions.items())),
            "models": {
                model: {
                    **score.result(),
                    "predicted": self.predicted[model],
                    "usable_labels_predicted": self.usable_labels_predicted[model],
                    "prediction_coverage": self.predicted[model] / self.slots if self.slots else None,
                    "common_coverage": score.compared / self.usable_labels if self.usable_labels else None,
                }
                for model, score in self.scores.items()
            },
        }


def weekday_features(history: History, target_day: date, slots: Iterable[Slot]) -> tuple[Predictions, Predictions]:
    comparison_days = [target_day - timedelta(days=offset) for offset in WEEKLY_OFFSETS]
    prior_week = {}
    averages = {}
    for location, hour in slots:
        values = [history.count(location, day, hour) for day in comparison_days]
        available = [value for value in values if value is not None]
        prior_week[(location, hour)] = values[0]
        averages[(location, hour)] = sum(available) / len(available) if available else None
    return prior_week, averages


def fit_lag_blend(dataset: Dataset, slots: tuple[Slot, ...]) -> Callable[[History], dict]:
    """Fit a shared convex weight on causally reconstructed training features."""

    @cache
    def daily_sums(day: date) -> tuple[float, float, int]:
        training_history = dataset.history(issue_time(day))
        core_slots = (slot for slot in slots if is_core(slot[1]))
        _, weekday = weekday_features(training_history, day, core_slots)
        numerator = denominator = 0.0
        samples = 0
        for (location, hour), average in weekday.items():
            row = dataset.observation(location, day, hour)
            recent = training_history.count(location, training_history.available_through, hour)
            if row is None or row.exclusion is not None or average is None or recent is None:
                continue
            delta = recent - average
            numerator += (row.count - average) * delta
            denominator += delta**2
            samples += 1
        return numerator, denominator, samples

    def fit(history: History) -> dict:
        last_day = history.available_through
        first_day = max(dataset.first_day, last_day - timedelta(days=TRAINING_DAYS - 1))
        sums = [daily_sums(day) for day in days(first_day, last_day)]
        numerator = math.fsum(item[0] for item in sums)
        denominator = math.fsum(item[1] for item in sums)
        return {
            "weight": min(1.0, max(0.0, numerator / denominator)) if denominator else 0.0,
            "training_first_day": first_day.isoformat() if sums else None,
            "training_last_day": last_day.isoformat() if sums else None,
            "training_rows": sum(item[2] for item in sums),
        }

    return fit


def evaluate(
    dataset: Dataset,
    config: Config,
    stream,
    *,
    chronos: Predictor | None = None,
) -> tuple[dict, dict]:
    if not dataset.first_day <= config.start <= config.end <= dataset.last_day:
        raise ValueError("evaluation range must be within the frozen dataset")
    slots = tuple((location, hour) for location in dataset.locations for hour in HOURS)
    models = tuple(MODEL_VERSIONS) + (("chronos",) if chronos is not None else ())
    fit = fit_lag_blend(dataset, slots)
    timings = {model: {"wall_seconds": 0.0, "cpu_seconds": 0.0} for model in models}
    evaluation: dict[tuple[str, str, str], Evaluation] = {}

    def timed(model, predict):
        wall, cpu = perf_counter(), process_time()
        result = predict()
        timings[model]["wall_seconds"] += perf_counter() - wall
        timings[model]["cpu_seconds"] += process_time() - cpu
        return result

    writer = csv.DictWriter(stream, fieldnames=[
        "target_date_jst", "issued_at_jst", "location_id", "hour_jst", "split",
        "core_hour", "actual", "quality_flag", "exclusion_reason", *models,
    ])
    writer.writeheader()
    fit_history = {}
    for day in days(config.start, config.end):
        issued_at = issue_time(day)
        history = dataset.history(issued_at)
        # Score labels are read only after all predictions for this issue time are generated.
        prior_week = timed("prior_week", lambda: {
            (location, hour): history.count(location, day - timedelta(days=7), hour)
            for location, hour in slots
        })
        _, weekday = timed("same_weekday_mean", lambda: weekday_features(history, day, slots))

        def lag():
            weights = fit(history)
            fit_history[day.isoformat()] = weights
            predictions = {}
            for (location, hour), average in weekday.items():
                recent = history.count(location, history.available_through, hour)
                if average is not None and recent is not None:
                    predictions[(location, hour)] = average + weights["weight"] * (recent - average)
                else:
                    predictions[(location, hour)] = average
            return predictions

        forecasts = {
            "prior_week": prior_week,
            "same_weekday_mean": weekday,
            "lag_blend": timed("lag_blend", lag),
        }
        if chronos is not None:
            forecasts["chronos"] = timed("chronos", lambda: chronos(history, day, dataset.locations))

        split = config.split(day)
        for location, hour in slots:
            observation = dataset.observation(location, day, hour)
            slot = (location, hour)
            predictions = {model: forecast.get(slot) for model, forecast in forecasts.items()}
            for model, predicted in predictions.items():
                if predicted is not None and (not math.isfinite(predicted) or predicted < 0):
                    raise ValueError(f"invalid prediction for {model} at {day} {slot}: {predicted}")
            core = is_core(hour)
            band = "05-23" if core else "00-04"
            groups = ((split, band, "all_locations"), (split, band, location))
            for key in groups:
                if key not in evaluation:
                    evaluation[key] = Evaluation(models)
                exclusion = evaluation[key].add(observation, predictions)
            writer.writerow({
                "target_date_jst": day, "issued_at_jst": issued_at.isoformat(), "location_id": location,
                "hour_jst": hour, "split": split, "core_hour": core,
                "actual": observation.count if observation is not None else None,
                "quality_flag": observation.quality if observation is not None else None,
                "exclusion_reason": exclusion, **predictions,
            })

    report: dict = {}
    for (split, band, location), summary in sorted(evaluation.items()):
        report.setdefault(split, {}).setdefault(band, {})[location] = summary.result()
    return report, {"model_timings": timings, "lag_blend_by_target_date": fit_history}


def load_dataset(paths: list[Path]) -> tuple[Dataset, list[dict], str]:
    import duckdb

    with duckdb.connect() as database:
        table = database.from_parquet([str(path) for path in paths])
        entries = table.aggregate("dataset_version, data_classification, count(*) AS rows").fetchall()
        rows = table.project(
            "location_id, observed_date_jst, hour_jst, passing_count, quality_flag, is_core_observation_hour"
        ).fetchall()
    versions = [
        {"id": version, "classification": classification, "rows": count}
        for version, classification, count in sorted(entries)
    ]
    return Dataset(Observation(*row) for row in rows), versions, duckdb.__version__


def sha256_file(path: Path) -> str:
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def write_json(path: Path, value: dict) -> None:
    path.write_text(json.dumps(value, indent=2, sort_keys=True, allow_nan=False) + "\n", encoding="utf-8")


def configuration(args, sources: list[dict], versions: list[dict], duckdb_version: str) -> dict:
    config = Config(args.start, args.final_start, args.end)
    model_versions = dict(MODEL_VERSIONS)
    code_hashes = {Path(__file__).name: sha256_file(Path(__file__))}
    if args.chronos_revision is not None:
        model_versions["chronos"] = args.chronos_revision
        code_hashes["chronos.py"] = sha256_file(Path(__file__).with_name("chronos.py"))
    return {
        "evaluation_period": {key: value.isoformat() for key, value in asdict(config).items()},
        "observation_policy": {
            "zone": "Asia/Tokyo",
            "issue_hour_previous_day_jst": ISSUE_HOUR,
            "assumed_release_hour_next_day_jst": RELEASE_HOUR,
            "availability_basis": "assumption applied to the latest values in a frozen bulk download",
            "core_hours_jst": [5, 23],
            "required_quality_flag": "ok",
        },
        "inputs": sources,
        "dataset_versions": versions,
        "model_versions": model_versions,
        "model_parameters": {
            "weekly_offsets_days": WEEKLY_OFFSETS,
            "lag_blend_training_days": TRAINING_DAYS,
            "lag_blend_recent_lag_days": 2,
            "lag_blend_optimizer": "least squares on available core hours with one weight clipped to [0,1]",
        },
        "source_code_sha256": code_hashes,
        "runtime": {"python": platform.python_version(), "duckdb": duckdb_version},
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, help="Parquet path or quoted glob of one frozen snapshot")
    parser.add_argument("--output", required=True, type=Path, help="new directory for experiment artifacts")
    parser.add_argument("--start", type=date.fromisoformat, default=date(2026, 10, 1))
    parser.add_argument("--final-start", type=date.fromisoformat, default=date(2026, 11, 1))
    parser.add_argument("--end", type=date.fromisoformat, default=date(2026, 12, 5))
    parser.add_argument("--chronos-revision", help="model commit SHA to include the optional CPU comparison")
    args = parser.parse_args(argv)

    try:
        if args.output.exists():
            raise ValueError(f"output already exists: {args.output}")
        paths = sorted({Path(path).resolve() for path in glob.glob(args.input)})
        if not paths:
            raise ValueError(f"no Parquet inputs match: {args.input}")
        start, cpu_start = perf_counter(), process_time()
        sources = [{"name": path.name, "sha256": sha256_file(path)} for path in paths]
        dataset, dataset_versions, duckdb_version = load_dataset(paths)
        if [sha256_file(path) for path in paths] != [source["sha256"] for source in sources]:
            raise ValueError("input Parquet changed during reading")
        config = Config(args.start, args.final_start, args.end)
        experiment = configuration(args, sources, dataset_versions, duckdb_version)
        chronos = None
        if args.chronos_revision is not None:
            from .chronos import make_chronos

            load_wall, load_cpu = perf_counter(), process_time()
            chronos = make_chronos(args.chronos_revision)
            experiment["chronos_initialization"] = getattr(chronos, "metadata", {})
            initialization = {"wall_seconds": perf_counter() - load_wall, "cpu_seconds": process_time() - load_cpu}
        else:
            initialization = None

        run_id = hashlib.sha256(json.dumps(experiment, sort_keys=True).encode("utf-8")).hexdigest()
        args.output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".backtest-", dir=args.output.parent) as temporary:
            package = Path(temporary) / "results"
            package.mkdir()
            with (package / "predictions.csv").open("w", encoding="utf-8", newline="") as stream:
                report, details = evaluate(dataset, config, stream, chronos=chronos)
            write_json(package / "metrics.json", report)
            manifest = {
                "experiment_type": "retrospective_backtest",
                "run_id": run_id,
                "location_count": len(dataset.locations),
                "snapshot_first_day": dataset.first_day.isoformat(),
                "snapshot_last_day": dataset.last_day.isoformat(),
                "experiment": experiment,
                "execution": {
                    **details,
                    "chronos_initialization": initialization,
                    "wall_seconds": perf_counter() - start,
                    "cpu_seconds": process_time() - cpu_start,
                    "process_peak_rss_bytes": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
                    * (1 if sys.platform == "darwin" else 1024),
                },
                "output_sha256": {
                    name: sha256_file(package / name) for name in ("metrics.json", "predictions.csv")
                },
            }
            write_json(package / "manifest.json", manifest)
            if args.output.exists():
                raise ValueError(f"output already exists: {args.output}")
            package.rename(args.output)
        print(f"{run_id} {args.output}")
    except (ImportError, ValueError, OSError) as error:
        print(f"forecast backtest: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
