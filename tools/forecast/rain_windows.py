"""Compare passage counts near a shower's onset with the same hours on dry days."""

import argparse
from collections import defaultdict
import csv
from dataclasses import dataclass
from datetime import date
import math
from pathlib import Path
from statistics import mean

INPUT_FIELDS = ("date", "location_id", "hour", "actual", "precipitation_mm", "temperature_c", "excluded")
OUTPUT_FIELDS = ("date", "location_id", "hour", "offset", "actual", "baseline", "precipitation_mm", "control_dates")
OFFSETS = tuple(range(-2, 3))
CONTROL_WEEKS = tuple(week for week in range(-6, 7) if week)


@dataclass(frozen=True)
class Observation:
    actual: float | None
    precipitation_mm: float | None
    temperature_c: float | None
    excluded: bool


def parse_value(text, *, nonnegative=False):
    if text == "":
        return None
    value = float(text)
    if not math.isfinite(value) or (nonnegative and value < 0):
        raise ValueError(f"Invalid observation value: {text!r}")
    return value


def read_observations(path):
    observations = defaultdict(dict)
    with path.open(newline="", encoding="utf-8-sig") as stream:
        source = csv.DictReader(stream)
        columns = source.fieldnames or []
        if len(columns) != len(INPUT_FIELDS) or set(columns) != set(INPUT_FIELDS):
            raise ValueError(f"Unexpected observation CSV columns: {path}")
        for fields in source:
            try:
                if None in fields or None in fields.values():
                    raise ValueError("Incorrect column count")
                ordinal = date.fromisoformat(fields["date"]).toordinal()
                location, hour = fields["location_id"], int(fields["hour"])
                if not location or location != location.strip() or not 0 <= hour <= 23:
                    raise ValueError("Invalid location or hour")
                excluded = fields["excluded"]
                if excluded not in ("0", "1"):
                    raise ValueError("Expected excluded to be 0 or 1")
                location_day = observations[ordinal, location]
                if hour in location_day:
                    raise ValueError("Duplicate observation slot")
                location_day[hour] = Observation(
                    parse_value(fields["actual"], nonnegative=True),
                    parse_value(fields["precipitation_mm"], nonnegative=True),
                    parse_value(fields["temperature_c"]),
                    excluded == "1",
                )
            except ValueError as error:
                raise ValueError(f"{path}:{source.line_num}: {error}") from error
    return observations


def complete_window(day, hour):
    window = []
    for offset in OFFSETS:
        row = day.get(hour + offset)
        if (row is None or row.excluded or row.actual is None or row.precipitation_mm is None
                or row.temperature_c is None or row.temperature_c < 5):
            return None
        window.append(row)
    return window


def first_onset(day):
    for hour in range(9, 20):
        window = complete_window(day, hour)
        if (window is not None and window[0].precipitation_mm == window[1].precipitation_mm == 0
                and window[2].precipitation_mm >= 0.5):
            return hour, window
    return None


def compare_windows(observations):
    for (ordinal, location), day in sorted(observations.items()):
        onset = first_onset(day)
        if onset is None:
            continue
        hour, window = onset
        controls = []
        control_days = []
        for week in CONTROL_WEEKS:
            control = ordinal + 7 * week
            control_window = complete_window(observations.get((control, location), {}), hour)
            if control_window is not None and all(row.precipitation_mm == 0 for row in control_window):
                controls.append(control_window)
                control_days.append(date.fromordinal(control).isoformat())
        if len(controls) < 2:
            continue
        stamp = date.fromordinal(ordinal).isoformat()
        dates = ";".join(control_days)
        for offset, row, matched in zip(OFFSETS, window, zip(*controls, strict=True), strict=True):
            baseline = mean(item.actual for item in matched)
            yield stamp, location, hour, offset, row.actual, baseline, row.precipitation_mm, dates


def run(source, destination):
    observations = read_observations(source)
    with destination.open("x", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(OUTPUT_FIELDS)
        writer.writerows(compare_windows(observations))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    run(args.input, args.output)


if __name__ == "__main__":
    main()
