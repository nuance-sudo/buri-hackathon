"""Match hourly counts at the underpass south entrance (08) and west of Marier (11)."""

import csv
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import date
import math
from pathlib import Path

from .afternoon import MODELS
from .site_weights import number


SITES = ("08", "11")
COUNTS = ("actual", *MODELS)
REQUIRED = {"date", "location_id", "hour", "rain_mm", "forecast_mm", *COUNTS}
Slot = tuple[date, int]


@dataclass(frozen=True)
class Pair:
    day: date
    hour: int
    morning_mm: float | None
    forecast_mm: float | None
    actual: tuple[float, float]
    chronos: tuple[float, float]
    calibrated: tuple[float, float]
    combined: tuple[float, float]
    forecast_only: tuple[float, float]
    morning_forecast: tuple[float, float]


@dataclass(frozen=True)
class InputRow:
    day: date
    hour: int
    location: str
    morning_mm: float | None
    forecast_mm: float | None
    counts: dict[str, float | None]


def read_inputs(paths: list[Path]) -> Iterator[InputRow]:
    """Validate the required fields and require a unique row per site and hour."""
    if not paths:
        raise ValueError("At least one forecast CSV is required")
    seen = set()
    for path in paths:
        with path.open(encoding="utf-8-sig", newline="") as stream:
            reader = csv.DictReader(stream)
            fields = reader.fieldnames or []
            if "" in fields or len(fields) != len(set(fields)) or not REQUIRED.issubset(fields):
                raise ValueError(f"Invalid forecast columns: {path}")
            for row in reader:
                try:
                    if None in row or None in row.values():
                        raise ValueError("Incorrect column count")
                    day = date.fromisoformat(row["date"])
                    hour = int(row["hour"])
                    location = row["location_id"]
                    if day.isoformat() != row["date"] or not 13 <= hour <= 23:
                        raise ValueError("Invalid date or target hour")
                    if not location or location != location.strip():
                        raise ValueError("Invalid location")
                    key = day, hour, location
                    if key in seen:
                        raise ValueError(f"Duplicate forecast row: {key}")
                    seen.add(key)
                    yield InputRow(
                        day, hour, location,
                        number(row, "rain_mm", optional=True),
                        number(row, "forecast_mm", optional=True),
                        {name: number(row, name, optional=True) for name in COUNTS},
                    )
                except ValueError as error:
                    raise ValueError(f"{path}:{reader.line_num}: {error}") from error


def load_pairs(
    paths: list[Path], *, weather_by_slot: dict[Slot, float | None] | None = None,
) -> list[Pair]:
    """Load complete pairs and optionally export forecasts before count filtering.

    A slot with just one study site still contributes its forecast. A slot with
    neither site is absent from weather_by_slot.
    """
    rows_by_slot: dict[Slot, dict[str, InputRow]] = {}
    mornings: dict[date, float | None] = {}
    forecasts: dict[Slot, float | None] = {}
    for row in read_inputs(paths):
        if row.location not in SITES:
            continue
        key = row.day, row.hour
        if mornings.setdefault(row.day, row.morning_mm) != row.morning_mm:
            raise ValueError(f"Inconsistent morning precipitation on {row.day}")
        if forecasts.setdefault(key, row.forecast_mm) != row.forecast_mm:
            raise ValueError(f"Inconsistent precipitation forecast at {key}")
        rows_by_slot.setdefault(key, {})[row.location] = row

    pairs = []
    for (day, hour), by_site in sorted(rows_by_slot.items()):
        if len(by_site) != len(SITES):
            continue
        underpass, marier = (by_site[site] for site in SITES)
        counts = {}
        for name in COUNTS:
            left, right = underpass.counts[name], marier.counts[name]
            if left is not None and right is not None:
                counts[name] = left, right
        if len(counts) != len(COUNTS) or counts["actual"] == (0, 0):
            continue
        pairs.append(Pair(day, hour, underpass.morning_mm, underpass.forecast_mm, **counts))

    if weather_by_slot is not None:
        weather_by_slot.update(forecasts)
    return pairs


def share(counts: tuple[float, float]) -> float | None:
    """Return the underpass fraction of the two counts, when defined."""
    underpass, marier = counts
    total = underpass + marier
    if total == 0:
        return None
    if math.isinf(total):
        return (underpass / 2) / (underpass / 2 + marier / 2)
    return underpass / total
