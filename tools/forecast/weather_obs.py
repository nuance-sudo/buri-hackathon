"""Read the Toyama JMA observations used by the intraday forecast experiment."""
from datetime import timedelta, timezone
from pathlib import Path
from typing import TypedDict

from fabric.toyama_pulse_fabric.transform import csv_rows
from fabric.toyama_pulse_fabric.weather import USABLE, obsdl_instant, obsdl_metrics, obsdl_value


JST = timezone(timedelta(hours=9))
STATION_NAME = "富山"
METRIC_KEYS = {
    "air_temperature_c": "temperature_c",
    "precipitation_mm": "precipitation_mm",
    "snow_depth_cm": "snow_depth_cm",
}


class WeatherObservation(TypedDict):
    observed_at_jst: str
    precipitation_mm: float | None
    snow_depth_cm: float | None
    temperature_c: float | None


def read_obsdl(path: Path) -> list[WeatherObservation]:
    """Key each obsdl row by its JST timestamp, the end of its precipitation interval."""
    content = path.read_bytes()
    if content.removeprefix(b"\xef\xbb\xbf").lstrip().startswith(b"<"):
        raise ValueError(f"Expected a JMA obsdl CSV, received an HTML response: {path}")
    rows = csv_rows(content, "cp932")
    start, width, metrics = obsdl_metrics(rows, STATION_NAME)
    columns = {metric: (group, supports_absence)
               for (metric, _, _, supports_absence), group in metrics.items()
               if metric in METRIC_KEYS}
    missing = METRIC_KEYS.keys() - columns.keys()
    if missing:
        raise ValueError(f"Missing Toyama obsdl metrics: {', '.join(sorted(missing))}")

    observations = {}
    for row in rows[start:]:
        if not any(cell.strip() for cell in row):
            continue
        if len(row) != width:
            raise ValueError("Invalid JMA obsdl row width")
        instant = obsdl_instant(row[0]).replace(tzinfo=JST).isoformat(timespec="seconds")
        if instant in observations:
            raise ValueError(f"Duplicate JMA obsdl timestamp: {instant}")

        values = {}
        for metric, (group, supports_absence) in columns.items():
            raw = row[group[""]]
            quality_code = row[group["品質情報"]].strip()
            phenomenon = row[group["現象なし情報"]].strip() if "現象なし情報" in group else ""
            value, quality, _ = obsdl_value(raw, quality_code, phenomenon, supports_absence)
            values[METRIC_KEYS[metric]] = value if quality in USABLE else None
        observations[instant] = WeatherObservation(
            observed_at_jst=instant,
            precipitation_mm=values["precipitation_mm"],
            snow_depth_cm=values["snow_depth_cm"],
            temperature_c=values["temperature_c"],
        )
    if not observations:
        raise ValueError("No hourly Toyama observations")
    return [observations[instant] for instant in sorted(observations)]
