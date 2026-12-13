"""Compare hourly corrections on top of frozen, out-of-sample predictions."""

from __future__ import annotations

import argparse
import csv
import json
import math
import sys
from collections import defaultdict
from datetime import date
from pathlib import Path
from statistics import median

from .backtest import Slot, issue_time, release_time
from .event_schedule import MODES, select, slots


def exposures(events: list[dict]) -> dict[Slot, dict]:
    """Map already selected schedules to distinct camera-hours."""
    grid = defaultdict(lambda: {"ids": [], "rate": 0.0, "offset": None})
    for event in events:
        if event["status"] != "scheduled":
            continue
        kind = event["kind"]
        if kind == "game":
            # Relative to tip-off. +2/+3 are proxies, not observed end times.
            start = int(event["start"][:2])
            for site in event["sites"]:
                for offset in range(-2, 4):
                    if not 0 <= start + offset < 24:
                        continue
                    cell = grid[site, start + offset]
                    if cell["offset"] is not None:
                        raise ValueError("Overlapping games at a camera-hour")
                    cell["offset"] = offset
                    cell["ids"].append(event["id"])
                    if offset not in (0, 1):
                        cell["rate"] = max(cell["rate"], 0.1)
        elif kind in ("local", "large"):
            for site, hour, phase in slots(event):
                cell = grid[site, hour]
                cell["ids"].append(event["id"])
                rate = 0.1 if phase == "during" else (0.2 if kind == "large" else 0)
                cell["rate"] = max(cell["rate"], rate)
        else:
            raise ValueError(f"Unknown kind: {kind}")
    return dict(grid)


def number(value: str) -> float | None:
    if value == "":
        return None
    n = float(value)
    if not math.isfinite(n) or n < 0:
        raise ValueError("Counts and baseline predictions must be finite and nonnegative")
    return n


def replay(events: list[dict], rows, first_test: date, mode: str):
    """Fit once on available pre-test game residuals, then emit forecasts only."""
    if mode not in MODES:
        raise ValueError("Unknown schedule mode")
    training = defaultdict(list)
    grids = {}
    seen = set()
    test = []
    cutoff = issue_time(first_test)
    for row in rows:
        day = date.fromisoformat(row["date"])
        site, hour = row["location_id"], int(row["hour"])
        key = day, site, hour
        if not site or not 0 <= hour < 24 or key in seen:
            raise ValueError(f"Invalid or duplicate forecast key: {key}")
        seen.add(key)
        base = number(row["combined"])
        if base is None:
            continue
        if day not in grids:
            grids[day] = exposures(select(events, day, mode))
        cell = grids[day].get((site, hour))
        offset = cell["offset"] if cell else None
        if day >= first_test:
            test.append((day, site, hour, base, cell))
        elif offset is not None and release_time(day) <= cutoff:
            actual = number(row["actual"])
            if actual is not None:
                training[site, offset].append(actual - base)

    profile = {key: median(values) * len(values) / (len(values) + 4)
               for key, values in training.items()}
    for day, site, hour, base, cell in test:
        offset = cell["offset"] if cell else None
        key = site, offset
        game = max(0.0, base + profile.get(key, 0.0))
        rule = base * (1 + cell["rate"]) if cell else base
        yield {
            "date": day.isoformat(), "location_id": site, "hour": hour,
            "events": "|".join(cell["ids"]) if cell else "", "offset": offset,
            "samples": len(training.get(key, [])), "base": base,
            "blanket": base * 1.1 if cell else base, "rule": rule,
            "games_only": game, "mixed": game if offset is not None else rule,
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("calendar", type=Path)
    parser.add_argument("rows", type=Path)
    parser.add_argument("--first-test", type=date.fromisoformat, required=True)
    parser.add_argument("--mode", choices=sorted(MODES), default="strict")
    args = parser.parse_args()
    events = json.loads(args.calendar.read_text(encoding="utf-8"))
    with args.rows.open(encoding="utf-8-sig", newline="") as stream:
        writer = None
        for result in replay(events, csv.DictReader(stream), args.first_test, args.mode):
            if writer is None:
                writer = csv.DictWriter(sys.stdout, fieldnames=list(result))
                writer.writeheader()
            writer.writerow(result)


if __name__ == "__main__":
    main()
