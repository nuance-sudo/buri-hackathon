"""Read the three completed Toyama morning hours from a saved AMeDAS snapshot."""

from datetime import datetime
import json
import math
from pathlib import Path
import re

from .weather_obs import JST, WeatherObservation


def _measurement(sample: object, *, nonnegative: bool = False) -> float | None:
    if not isinstance(sample, list) or len(sample) != 2:
        return None
    value, quality = sample
    if type(quality) is not int or quality != 0 or type(value) not in (int, float):
        return None
    try:
        valid = math.isfinite(value)
    except OverflowError:
        return None
    if not valid or (nonnegative and value < 0):
        return None
    return float(value)


def read_morning(
    path: Path, fetched_at: datetime, issued_at: datetime,
) -> list[WeatherObservation]:
    """Return the 09–11 JST observations available when the forecast was issued."""
    if fetched_at.utcoffset() is None or issued_at.utcoffset() is None:
        raise ValueError("AMeDAS acquisition and issue times require a time zone")
    fetched = fetched_at.astimezone(JST)
    issued = issued_at.astimezone(JST)
    if fetched > issued:
        raise ValueError("AMeDAS snapshot was fetched after forecast issue")
    if fetched.date() != issued.date():
        raise ValueError("AMeDAS snapshot must be fetched on the JST issue date")

    snapshot = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(snapshot, dict) or not snapshot:
        raise ValueError("Expected a nonempty AMeDAS point snapshot")

    result = []
    for timestamp, row in sorted(snapshot.items()):
        if not re.fullmatch(r"[0-9]{14}", timestamp):
            raise ValueError(f"Invalid AMeDAS timestamp: {timestamp!r}")
        instant = datetime.strptime(timestamp, "%Y%m%d%H%M%S").replace(tzinfo=JST)
        if instant.date() != issued.date():
            raise ValueError("AMeDAS observation date differs from the JST issue date")
        if not isinstance(row, dict) or (row.get("prefNumber"), row.get("observationNumber")) != (55, 102):
            raise ValueError("Expected Toyama AMeDAS station 55102")
        if instant.hour not in (9, 10, 11) or instant.minute or instant.second or instant > fetched:
            continue
        result.append(WeatherObservation(
            observed_at_jst=instant.isoformat(timespec="seconds"),
            precipitation_mm=_measurement(row.get("precipitation1h"), nonnegative=True),
            snow_depth_cm=_measurement(row.get("snow"), nonnegative=True),
            temperature_c=_measurement(row.get("temp")),
        ))
    return result
