"""Compare precipitation and snow adjustments in a historical forecast replay."""
from __future__ import annotations

import argparse
import csv
import math
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path
from statistics import median

FIELDS = ("date", "location_id", "hour", "actual", "chronos", "forecast_mm",
          "forecast_snow_cm", "previous_depth_cm")
OUTPUT = ("date", "location_id", "hour", "chronos", "precipitation", "snow", "group")


def value(raw):
    if raw == "":
        return None
    x = float(raw)
    if not math.isfinite(x) or x < 0:
        raise ValueError("Expected finite nonnegative values or a blank")
    return x


def weather_class(mm, snowfall, depth):
    if mm is None:
        return None, "no_forecast"
    rain = "dry" if mm < .1 else "light" if mm < .5 else "wet"
    if snowfall is None:
        return rain, "unknown"
    if snowfall >= .1:
        return rain, "snow"
    if depth is None:
        return rain, "unknown"
    return rain, "cover" if depth >= 1 else "bare"


def factor(values, prior):
    """Shrink the median to its parent using 24 pseudo-observations."""
    n = len(values)
    if not n:
        return prior
    return min(2., max(.4, (median(values) * n + 24 * prior) / (n + 24)))


def replay(source: Path, output: Path) -> None:
    by_date = defaultdict(dict)
    with source.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        if tuple(reader.fieldnames or ()) != FIELDS:
            raise ValueError(f"Expected {FIELDS}")
        for row in reader:
            day = date.fromisoformat(row["date"])
            key = row["location_id"], int(row["hour"])
            if not key[0].strip() or key[1] not in range(24) or key in by_date[day] or None in row:
                raise ValueError(f"Invalid or duplicate slot {day} {key}")
            actual, forecast, mm, snow, depth = (value(row[k]) for k in FIELDS[3:])
            by_date[day][key] = actual, forecast, *weather_class(mm, snow, depth)

    pooled, split = defaultdict(list), defaultdict(list)
    days = sorted(by_date)
    cursor = 0
    with output.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(OUTPUT)
        for day in days:
            # Advance by calendar day even when whole days of measurements are missing.
            while cursor < len(days) and days[cursor] <= day - timedelta(days=2):
                for (site, h), (actual, base, rain, group) in by_date[days[cursor]].items():
                    if h < 5 or actual is None or base is None or rain is None:
                        continue
                    ratio = (actual + 10) / (base + 10)
                    pooled[site, rain].append(ratio)
                    if group != "unknown":
                        split[site, rain, group].append(ratio)
                cursor += 1
            parents = {k: factor(v, 1.) for k, v in pooled.items()}
            children = {k: factor(v, parents[k[:2]]) for k, v in split.items()}
            for (site, h), (_, base, rain, group) in sorted(by_date[day].items()):
                parent = parents.get((site, rain), 1.) if h >= 5 else 1.
                child = children.get((site, rain, group), parent) if h >= 5 else 1.
                writer.writerow((day, site, h, base, None if base is None else parent * base,
                                 None if base is None else child * base, group))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    replay(args.input, args.output)
