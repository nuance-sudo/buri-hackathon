"""Read a saved ECMWF IFS run for Toyama and align precipitation to the target hours."""

from datetime import date, datetime, time, timedelta, timezone
from hashlib import sha256
import json
import math
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from .weather_obs import JST

RUN_HOST = "single-runs-api.open-meteo.com"
RUN_PATH = "/v1/forecast"
HOUR = timedelta(hours=1)


def read_run(folder: Path, day: date, *, issued_at: datetime | None = None) -> dict[int, float | None]:
    """Return 13–23 JST precipitation keyed by the start of each one-hour interval.

    Archived initialisation times alone do not establish when forecasts were
    published. Omit issued_at only for historical replay of archived runs.
    """
    run = datetime.combine(day - timedelta(days=1), time(12), timezone.utc)
    path = folder / f"{day}.json"
    raw = path.read_bytes()
    receipt = json.loads(path.with_suffix(".meta").read_bytes())
    if not isinstance(receipt, dict) or receipt.get("sha256") != sha256(raw).hexdigest():
        raise ValueError(f"Forecast digest mismatch: {path}")

    url = urlsplit(receipt["url"])
    query = parse_qs(url.query, keep_blank_values=True, strict_parsing=True)
    if (url.scheme, url.netloc, url.path, url.fragment) != ("https", RUN_HOST, RUN_PATH, "") or query != {
        "latitude": ["36.70"], "longitude": ["137.21"], "models": ["ecmwf_ifs"],
        "run": [run.strftime("%Y-%m-%dT%H:%M")], "forecast_days": ["2"],
        "hourly": ["precipitation,snowfall,temperature_2m"],
    }:
        raise ValueError(f"Unexpected forecast URL or initialisation: {path}")

    fetched = datetime.fromisoformat(receipt["fetched"])
    if fetched.utcoffset() is None or fetched < run:
        raise ValueError(f"Invalid forecast acquisition time: {path}")
    if issued_at is not None:
        if issued_at.utcoffset() is None:
            raise ValueError("Forecast issue time requires an offset")
        local_issue = issued_at.astimezone(JST)
        if local_issue.date() != day or local_issue.hour != 12:
            raise ValueError("Expected an issue during the target day's noon hour in JST")
        if fetched > local_issue:
            raise ValueError("Forecast run was fetched after the issue time")

    data = json.loads(raw)
    if (data["utc_offset_seconds"] != 0 or data["hourly_units"]["precipitation"] != "mm"
            or not 36.65 <= data["latitude"] <= 36.75
            or not 137.16 <= data["longitude"] <= 137.26):
        raise ValueError(f"Unexpected forecast grid, units or UTC offset: {path}")

    hourly = data["hourly"]
    timestamps, precipitation = hourly["time"], hourly["precipitation"]
    if len(timestamps) != len(precipitation):
        raise ValueError(f"Forecast timestamps and precipitation lengths differ: {path}")
    for index, (stamp, value) in enumerate(zip(timestamps, precipitation, strict=True)):
        if stamp != (run + index * HOUR).strftime("%Y-%m-%dT%H:%M"):
            raise ValueError(f"Invalid hourly UTC axis: {path}")
        if value is not None and (type(value) not in (int, float) or not math.isfinite(value) or value < 0):
            raise ValueError(f"Invalid precipitation: {path}")

    midnight = datetime.combine(day, time.min, JST)
    # The provider timestamps the preceding hour's total at its end.
    midnight_index = (midnight - run) // HOUR
    if len(timestamps) <= midnight_index + 24:
        raise ValueError(f"Forecast does not cover all target hours: {path}")
    return {hour: precipitation[midnight_index + hour + 1] for hour in range(13, 24)}
