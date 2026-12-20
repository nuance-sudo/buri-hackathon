"""Versioned event schedules and hourly JST features for pedestrian forecasts."""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterable, Iterator
from datetime import date, datetime
from urllib.parse import urlsplit

from .backtest import issue_time

MODES = {"strict", "published", "exploratory"}
REQUIRED = {
    "id", "date", "start", "end", "sites", "status", "published_at", "fetched_at", "source",
}


def _timestamp(value: str, field: str) -> datetime:
    try:
        stamp = datetime.fromisoformat(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{field} requires an ISO datetime with an offset") from exc
    if stamp.utcoffset() is None:
        raise ValueError(f"{field} requires an ISO datetime with an offset")
    return stamp


def _minute(value: str, *, is_end: bool = False) -> int:
    if is_end and value == "24:00":
        return 24 * 60
    if not isinstance(value, str) or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", value):
        raise ValueError("Event times require HH:MM in JST")
    hour, minute = map(int, value.split(":"))
    return hour * 60 + minute


def _window(event: dict) -> tuple[int, int | None]:
    start = _minute(event["start"])
    end = None if event["end"] is None else _minute(event["end"], is_end=True)
    if end is not None and end <= start:
        raise ValueError("Event end must follow start on the same JST date")
    return start, end


def _sites(event: dict) -> list[str]:
    sites = event["sites"]
    if (not isinstance(sites, list)
            or any(not isinstance(site, str) or not site.strip() for site in sites)
            or len(set(sites)) != len(sites)
            or (not sites and event["status"] == "scheduled")):
        raise ValueError("Event sites require distinct, nonempty location IDs")
    return sites


def _payload(event: dict) -> dict:
    """Ignore the receipt time when comparing repeated snapshots."""
    return {key: value for key, value in event.items() if key != "fetched_at"}


def select(events: Iterable[dict], target: date, mode: str, *, as_of: datetime | None = None) -> list[dict]:
    """Select versions before filtering for scheduled events on the target date.

    Strict mode uses the records actually received by the forecast deadline.
    Published mode approximates availability from known publication dates.
    Exploratory mode additionally accepts unambiguous, undated schedules.
    """
    if mode not in MODES:
        raise ValueError(f"Unknown schedule mode: {mode!r}")
    cutoff = issue_time(target)
    if as_of is not None:
        cutoff = min(cutoff, as_of)
    history: dict[str, list[tuple[datetime | None, datetime, dict]]] = defaultdict(list)
    for event in events:
        if not isinstance(event, dict) or REQUIRED - event.keys():
            raise ValueError(f"Event records require {', '.join(sorted(REQUIRED))}")
        if not isinstance(event["id"], str) or not event["id"].strip():
            raise ValueError("Event id must be a nonempty string")
        event_day = date.fromisoformat(event["date"]) if isinstance(event["date"], str) else None
        if event_day is None or event_day.isoformat() != event["date"]:
            raise ValueError("Event date requires YYYY-MM-DD")
        if event["status"] not in ("scheduled", "cancelled"):
            raise ValueError("Event status must be scheduled or cancelled")
        _window(event)
        _sites(event)
        source = urlsplit(event["source"]) if isinstance(event["source"], str) else None
        if source is None or source.scheme not in ("http", "https") or not source.hostname:
            raise ValueError("Event source requires an HTTP(S) URL")
        fetched = _timestamp(event["fetched_at"], "fetched_at")
        published = (None if event["published_at"] is None
                     else _timestamp(event["published_at"], "published_at"))
        if published is not None and published > fetched:
            raise ValueError("Event publication cannot follow its receipt")
        history[event["id"]].append((published, fetched, event))

    selected = []
    for event_id, versions in sorted(history.items()):
        eligible = [
            row for row in versions
            if row[0] is not None and row[0] <= cutoff and (mode != "strict" or row[1] <= cutoff)
        ]
        if eligible:
            latest_publication = max(row[0] for row in eligible)
            latest = [row for row in eligible if row[0] == latest_publication]
            if mode == "strict":
                latest_receipt = max(row[1] for row in latest)
                latest = [row for row in latest if row[1] == latest_receipt]
            _, _, event = min(latest, key=lambda row: row[1])
            if any(_payload(row[2]) != _payload(event) for row in latest):
                raise ValueError(f"Conflicting event versions at the same time: {event_id}")
        elif mode == "exploratory":
            published, _, event = min(versions, key=lambda row: row[1])
            if published is not None or any(_payload(row[2]) != _payload(event) for row in versions):
                continue
        else:
            continue
        if event["date"] == target.isoformat() and event["status"] == "scheduled":
            selected.append(event)
    return selected


def slots(event: dict) -> Iterator[tuple[str, int, str]]:
    """Yield each intersecting hour and the adjacent two hours per camera."""
    if event["status"] != "scheduled":
        return
    start, end = _window(event)
    first = start // 60
    stop = first + 1 if end is None else (end + 59) // 60
    for site in _sites(event):
        for hour in range(max(0, first - 2), first):
            yield site, hour, "before"
        for hour in range(first, stop):
            yield site, hour, "during"
        if end is not None:
            for hour in range(stop, min(24, stop + 2)):
                yield site, hour, "after"
