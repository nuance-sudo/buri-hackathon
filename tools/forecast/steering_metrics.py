"""Score all steering variants on the same observed camera-hours."""

from collections import defaultdict
from math import isfinite
from numbers import Integral, Real

from .backtest import Score

MODELS = ("base", "rule", "event", "history", "both")


def _score(rows):
    results = {}
    for model in MODELS:
        score = Score()
        for row in rows:
            score.add(row["observed"], row[model])
        result = score.result()
        results[model] = {
            "n": result["compared"],
            "mae": result["mae"],
            "wape": 100 * result["wape"] if result["wape"] is not None else None,
            "bias": result["bias"],
        }
    return results


def summarize(rows: list[dict]) -> dict:
    """Return whole-sample, per-event and per-day scores, with WAPE in percent."""
    if not rows:
        raise ValueError("No common evaluation rows")

    seen = set()
    by_event = defaultdict(list)
    by_day = defaultdict(list)
    for row in rows:
        day, event, location = (row.get(field) for field in ("date", "series_id", "location_id"))
        hour = row.get("hour")
        if not all(isinstance(value, str) and value for value in (day, event, location)):
            raise ValueError("Expected a date, event and location in each evaluation row")
        if isinstance(hour, bool) or not isinstance(hour, Integral) or not 0 <= hour < 24:
            raise ValueError(f"Invalid evaluation hour: {hour!r}")
        key = day, location, hour
        if key in seen:
            raise ValueError(f"Duplicate evaluation camera-hour: {key}")
        seen.add(key)

        for field in ("observed", *MODELS):
            value = row.get(field)
            if isinstance(value, bool) or not isinstance(value, Real) or not isfinite(value) or value < 0:
                raise ValueError(f"Invalid {field} for {key}: {value!r}")

        by_event[event].append(row)
        by_day[day].append(row)

    return {
        "all": _score(rows),
        "by_event": {event: _score(group) for event, group in by_event.items()},
        "by_day": {day: _score(group) for day, group in by_day.items()},
    }
