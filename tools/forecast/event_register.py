"""Expand reviewed venue schedules into forecast inputs or sparse hourly records."""

import argparse
import json
import math
from datetime import date
from pathlib import Path

from .event_schedule import select, slots

REFERENCE = Path(__file__).resolve().parents[2] / "data/reference"
REGISTER = REFERENCE / "toyama_event_schedule.json"


def expand(records: list[dict]) -> list[dict]:
    cameras = json.loads((REFERENCE / "toyama_ai_camera_locations.json").read_text(encoding="utf-8"))
    known = {camera["location_id"] for camera in cameras["cameras"]}
    events = []
    for record in records:
        common = record.copy()
        edition = common.pop("edition")
        sessions = common.pop("sessions")
        distances = common["distance_m"]
        if not edition or ":" in edition or not sessions or not common["name"] or not common["venue"]:
            raise ValueError("Expected edition, sessions, name and venue")
        if common["kind"] not in {"local", "large", "game"}:
            raise ValueError("Unknown event kind")
        if not distances or not known.issuperset(distances):
            raise ValueError("Expected known camera IDs")
        for distance in distances.values():
            if type(distance) not in (float, int) or not math.isfinite(distance) or distance < 0:
                raise ValueError("Expected finite nonnegative distance in metres")
        for key, (day, start, end) in sessions.items():
            # The original day stays in the ID even if a later notice moves this session.
            if date.fromisoformat(key).isoformat() != key:
                raise ValueError("Session key must be the original YYYY-MM-DD")
            events.append({**common, "id": f"{edition}:{key}", "date": day,
                           "start": start, "end": end, "sites": sorted(distances)})
    # Validate every revision with the same rules as the downstream forecast.
    by_id = {}
    for event in events:
        by_id.setdefault(event["id"], []).append(event)
    for versions in by_id.values():
        for day in {date.fromisoformat(event["date"]) for event in versions}:
            select(versions, day, "strict")
    return events


def hourly(events, target):
    for event in select(events, target, "strict"):
        for site, hour, phase in slots(event):
            yield {"date": target.isoformat(), "site": site, "hour": hour,
                   "id": event["id"], "phase": phase, "distance_m": event["distance_m"][site]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--register", type=Path, default=REGISTER)
    parser.add_argument("--day", type=date.fromisoformat, help="Strict hourly view for YYYY-MM-DD")
    args = parser.parse_args()
    calendar = expand(json.loads(args.register.read_text(encoding="utf-8")))
    result = calendar if args.day is None else {
        "date": args.day.isoformat(), "coverage": "partial", "rows": list(hourly(calendar, args.day))
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
