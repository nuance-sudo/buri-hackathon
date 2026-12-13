"""Compare observed snow, snow cover and rain with nearby dry hours.

The symmetric matching window is for retrospective analysis of observations.
"""
from __future__ import annotations

import argparse
import csv
import math
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation
from pathlib import Path

INPUT = (
    "date", "location_id", "hour", "actual", "holiday", "event",
    "precipitation_mm", "snowfall_cm", "snow_depth_cm",
)
OUTPUT = ("date", "location_id", "hour", "condition", "actual", "baseline", "n_controls", "status")
WEEK_OFFSETS = tuple(range(-42, 0, 7)) + tuple(range(7, 43, 7))


def weather(precipitation: float | None, snowfall: float | None, depth: float | None) -> str:
    if precipitation is None or snowfall is None or depth is None:
        return "unknown"
    if snowfall >= 1:
        return "snow"
    if snowfall == 0 and depth >= 1 and precipitation == 0:
        return "cover"
    if snowfall == depth == 0 and precipitation >= 0.5:
        return "rain"
    if snowfall == depth == precipitation == 0:
        return "clear"
    return "other"


@dataclass(frozen=True)
class Slot:
    date: date
    location_id: str
    hour: int
    actual: int | None
    holiday: str
    event: str
    condition: str

    def control_key(self, offset: int = 0) -> tuple[int, str, int, str]:
        return self.date.toordinal() + offset, self.location_id, self.hour, self.holiday

    def exclusion(self) -> str | None:
        if self.event == "1":
            return "event"
        if not self.event or not self.holiday:
            return "missing_flags"
        if self.actual is None:
            return "missing_actual"
        if self.condition == "unknown":
            return "missing_weather"
        return None


def read_slots(path: Path) -> list[Slot]:
    slots = {}
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        if reader.fieldnames != list(INPUT):
            raise ValueError(f"Expected CSV columns {','.join(INPUT)}")
        for row in reader:
            try:
                if None in row or None in row.values():
                    raise ValueError("wrong number of columns")
                day = date.fromisoformat(row["date"])
                hour = int(row["hour"])
                location = row["location_id"]
                holiday, event = row["holiday"], row["event"]
                if day.isoformat() != row["date"] or not location.strip() or hour not in range(24):
                    raise ValueError("expected a JST date, location ID and hour from 0 to 23")
                if {holiday, event} - {"0", "1", ""}:
                    raise ValueError("expected holiday and event flags of 0 or 1, or missing")
                count = Decimal(row["actual"]) if row["actual"] else None
                if count is not None and (
                    not count.is_finite() or count < 0 or count != count.to_integral_value()
                ):
                    raise ValueError("expected a nonnegative integer count or a missing value")
                measurements = tuple(float(row[field]) if row[field] else None for field in INPUT[-3:])
                if any(v is not None and (not math.isfinite(v) or v < 0) for v in measurements):
                    raise ValueError("expected nonnegative finite weather observations or missing values")
                key = day, location, hour
                if key in slots:
                    raise ValueError("duplicate date, location ID and hour")
                slots[key] = Slot(day, location, hour, int(count) if count is not None else None,
                                  holiday, event, weather(*measurements))
            except (ValueError, InvalidOperation) as exc:
                raise ValueError(f"{path}:{reader.line_num}: {exc}") from exc
    return [slots[key] for key in sorted(slots) if key[2] >= 5]


def compare(input_path: Path, output_path: Path) -> None:
    slots = read_slots(input_path)
    controls = {
        slot.control_key(): slot.actual
        for slot in slots
        if slot.condition == "clear" and slot.exclusion() is None
    }
    with output_path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(OUTPUT)
        for slot in slots:
            status = slot.exclusion()
            baseline = None
            n_controls = 0
            if status is None and slot.condition in {"snow", "cover", "rain"}:
                counts = [controls.get(slot.control_key(offset)) for offset in WEEK_OFFSETS]
                available = [count for count in counts if count is not None]
                n_controls = len(available)
                if n_controls < 2:
                    status = "insufficient_controls"
                else:
                    baseline = sum(available) / n_controls
                    status = "ok" if baseline > 0 else "zero_baseline"
            elif status is None:
                status = "control" if slot.condition == "clear" else "unclassified_weather"
            writer.writerow((slot.date, slot.location_id, slot.hour, slot.condition,
                             slot.actual, baseline, n_controls, status))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        compare(args.input, args.output)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
