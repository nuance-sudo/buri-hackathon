"""CLI: hourly event phases for chosen locations, using strict schedule selection."""

from __future__ import annotations

import argparse
import csv
import json
import sys
from datetime import date

from .backtest import issue_time
from .event_schedule import select, slots

HEADER = ["date", "location_id", "hour", "as_of", "event_id", "phase"]


def build_rows(events: list, target: date, locations: list[str]) -> list[list]:
    """Return rows for all 24 hours of each location, in a deterministic order."""
    if any(not site.strip() for site in locations):
        raise ValueError("Location IDs cannot be blank")
    if len(set(locations)) != len(locations):
        raise ValueError("Duplicate location IDs are not allowed")
    as_of = issue_time(target).isoformat()
    found: dict[tuple[str, int], list[tuple[str, str]]] = {}
    for event in select(events, target, "strict"):
        for site, hour, phase in slots(event):
            found.setdefault((site, hour), []).append((event["id"], phase))
    rows = []
    for location in locations:
        for hour in range(24):
            matches = sorted(found.get((location, hour), []))
            if not matches:
                rows.append([target.isoformat(), location, hour, as_of, "", ""])
            for event_id, phase in matches:
                rows.append([target.isoformat(), location, hour, as_of, event_id, phase])
    return rows


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m tools.forecast.event_hours")
    parser.add_argument("calendar")
    parser.add_argument("date")
    parser.add_argument("locations", nargs="+")
    args = parser.parse_args(argv)
    try:
        target = date.fromisoformat(args.date)
        if target.isoformat() != args.date:
            raise ValueError("Expected YYYY-MM-DD")
        with open(args.calendar, encoding="utf-8") as handle:
            events = json.load(handle)
        if not isinstance(events, list):
            raise ValueError("Calendar must be a JSON array")
        rows = build_rows(events, target, args.locations)
    except (OSError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(HEADER)
    writer.writerows(rows)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
