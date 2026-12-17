"""Prepare the offline per-site rain calibration bundle for Chronos-3."""

from __future__ import annotations

import argparse
import csv
from datetime import date, datetime
import json
from pathlib import Path

import numpy as np
import pandas as pd

from . import rain_blend, rain_model
from .chronos import CONTEXT_DAYS
from .chronos_weather import HOURS, VERSION

LABEL_DELAY = rain_model.LABEL_DELAY
SOURCES = ("input", "rain", "rain_ledger", "holidays")


def date_key(value) -> str:
    return value.isoformat()[:10]


def nullable(values) -> list[float | None]:
    return [float(min(1., value)) if np.isfinite(value) else None for value in values]


def read_holidays(path: Path) -> set[date]:
    with path.open(encoding="cp932", newline="") as file:
        reader = csv.reader(file, strict=True)
        next(reader)
        return {datetime.strptime(row[0], "%Y/%m/%d").date() for row in reader if row}


def read_ledger(path: Path, rain_path: Path) -> dict:
    ledger = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(ledger, dict) or not isinstance(ledger.get("mode"), str):
        raise ValueError("Rain ledger needs a text mode")
    if ledger.get("sha256") != rain_model.sha256(rain_path):
        raise ValueError("Forecast series differs from its version ledger")
    return ledger


def build(args) -> dict:
    first, last, cutoff = args.first, args.last, args.cutoff
    if first > last or cutoff > first - pd.Timedelta(days=LABEL_DELAY):
        raise ValueError("Expected ordered cutoff and target dates with a two-day label delay")
    start = first - pd.Timedelta(days=CONTEXT_DAYS + 1)
    ledger = read_ledger(args.rain_ledger, args.rain)
    frame = rain_model.parse_input(args.input)
    if frame.date.min() > start or frame.date.max() < cutoff:
        raise ValueError("Input grid must cover the history window through the cutoff")
    frame = frame.loc[frame.date <= cutoff].reset_index(drop=True)
    rain = rain_model.read_rain(args.rain, frame)
    holidays = read_holidays(args.holidays)
    if not holidays or min(holidays).year > start.year or max(holidays).year < last.year:
        raise ValueError("Holiday table does not cover the requested years")

    sites = sorted(frame.location_id.unique().tolist())
    observations = rain_blend.calibration_history(frame, rain)
    if observations.empty:
        raise ValueError("Missing forecast history for calibration")
    factors = rain_blend.calibration_factors(observations)
    by_site = {
        site: {str(int(band)): float(value) for (location, band), value in factors.dropna().items()
               if location == site}
        for site in sites
    }
    window = frame.loc[frame.date >= start]
    rain_history = {
        date_key(day): nullable(rain[subset.index[:HOURS]])
        for day, subset in window.groupby("date")
    }
    return {
        "version": VERSION,
        "first": date_key(first),
        "last": date_key(last),
        "training_cutoff": date_key(cutoff),
        "historical_forecast_mode": ledger["mode"],
        "sites": sites,
        "factors": by_site,
        "rain_history": rain_history,
        "holidays": [day.isoformat() for day in sorted(holidays)
                     if start.date() <= day <= last.date()],
        "sources_sha256": {name: rain_model.sha256(getattr(args, name)) for name in SOURCES},
    }


def run(args) -> None:
    if args.output.exists():
        raise FileExistsError(f"Refusing to overwrite {args.output}")
    text = json.dumps(build(args), allow_nan=False, separators=(",", ":")) + "\n"
    with args.output.open("x", encoding="utf-8") as file:
        file.write(text)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("input", "rain", "rain-ledger", "holidays", "output"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    for name in ("first", "last", "cutoff"):
        parser.add_argument(f"--{name}", type=rain_model.parse_day, required=True)
    run(parser.parse_args(argv))


if __name__ == "__main__":
    main()
