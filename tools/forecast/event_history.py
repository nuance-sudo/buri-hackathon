"""Look up last year's results for events scheduled on a forecast target date."""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from datetime import date, datetime
from pathlib import Path
from urllib.parse import urlsplit

from . import event_schedule
from .backtest import JST, issue_time

METRICS = ("attendance", "visits", "starters")
KEYS = ("series_id", "venue_id", "metric")
REQUIRED = {"id", "name", "date", "series_id", "venue_id", "metric", "value", "source",
            "published_at", "fetched_at"}


def _duration(record: dict) -> int:
    days = record.get("duration_days", 1)
    if type(days) is not int or days < 1:
        raise ValueError("duration_days must be a positive integer")
    return days


def _check_text(record: dict, field: str) -> None:
    value = record[field]
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"History {field} must be a nonempty string")


def _validate(record: object) -> tuple[datetime | None, datetime]:
    if not isinstance(record, dict) or REQUIRED - record.keys():
        raise ValueError(f"History records require {', '.join(sorted(REQUIRED))}")
    for field in ("id", "name", "series_id", "venue_id"):
        _check_text(record, field)
    if record["metric"] not in METRICS:
        raise ValueError(f"History metric must be one of {', '.join(sorted(METRICS))}")
    value = record["value"]
    if type(value) is not int or value < 0:
        raise ValueError("History value must be a nonnegative integer")
    try:
        day = date.fromisoformat(record["date"])
    except (TypeError, ValueError):
        raise ValueError("History date requires YYYY-MM-DD") from None
    if day.isoformat() != record["date"]:
        raise ValueError("History date requires YYYY-MM-DD")
    source = urlsplit(record["source"]) if isinstance(record["source"], str) else None
    if source is None or source.scheme not in ("http", "https") or not source.hostname:
        raise ValueError("History source requires an HTTP(S) URL")
    fetched = event_schedule._timestamp(record["fetched_at"], "fetched_at")
    published = record["published_at"]
    if published is not None:
        published = event_schedule._timestamp(published, "published_at")
        if published > fetched:
            raise ValueError("History publication cannot follow its receipt")
    known = published or fetched
    if (known.astimezone(JST).date() - day).days < _duration(record) - 1:
        raise ValueError("Results cannot precede the final event day")
    return published, fetched


def visible(history: list, target: date) -> list[dict]:
    """Return the latest version of each result known by the forecast deadline."""
    cutoff = issue_time(target)
    versions: dict[str, list[tuple[datetime, datetime, dict]]] = defaultdict(list)
    for record in history:
        published, fetched = _validate(record)
        if published is not None and published <= cutoff and fetched <= cutoff:
            versions[record["id"]].append((published, fetched, record))
    chosen = []
    for record_id, rows in sorted(versions.items()):
        latest = max((row[0], row[1]) for row in rows)
        same = [row[2] for row in rows if (row[0], row[1]) == latest]
        if any(row != same[0] for row in same):
            raise ValueError(f"Conflicting history versions at the same time: {record_id}")
        chosen.append(same[0])
    return chosen


def lookup(calendar: list, history: list, target: date) -> list[dict]:
    events = event_schedule.select(calendar, target, "strict")
    results = visible(history, target)
    output = []
    for event in events:
        keys = {}
        for key in KEYS:
            value = event.get(key)
            if value is not None and (not isinstance(value, str) or not value.strip()):
                raise ValueError(f"Event {key} must be a nonempty string")
            keys[key] = value
        if keys["metric"] is not None and keys["metric"] not in METRICS:
            raise ValueError(f"Event metric must be one of {', '.join(sorted(METRICS))}")
        duration = _duration(event)
        matches = []
        if None in keys.values():
            status = "missing_key"
        else:
            matches = [
                record for record in results
                if date.fromisoformat(record["date"]).year == target.year - 1
                and _duration(record) == duration
                and all(record[key] == keys[key] for key in KEYS)
            ]
            matches.sort(key=lambda record: (record["date"], record["id"]))
            if not matches:
                status = "no_match"
            else:
                status = "matched" if len(matches) == 1 else "ambiguous"
        output.append({
            "event_id": event["id"],
            "status": status,
            "metric": keys["metric"],
            "duration_days": duration,
            "reference_value": matches[0]["value"] if status == "matched" else None,
            "matches": matches,
        })
    return output


def _load(path: str) -> list:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, list):
        raise ValueError(f"{path} must contain a JSON array")
    return data


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("calendar")
    parser.add_argument("history")
    parser.add_argument("--target", required=True, type=date.fromisoformat)
    args = parser.parse_args(argv)
    try:
        result = lookup(_load(args.calendar), _load(args.history), args.target)
    except (OSError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    json.dump(result, sys.stdout, ensure_ascii=False, indent=2)
    print()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
