"""Apply a snow-specific multiplier from data available before the target day."""

from __future__ import annotations

import argparse
from collections import defaultdict
import csv
from datetime import date, datetime, time, timedelta, timezone
import hashlib
from io import StringIO
import json
import math
from pathlib import Path
import sys
from urllib.error import HTTPError
from urllib.request import urlopen

from . import snow_adjust
from .amedas_now import _measurement
from .weather_obs import JST

VERSION = "toyama-snow-adjust-v1"
HOUR = timedelta(hours=1)
SITE_IDS = tuple(f"{index:02d}" for index in range(1, 28))
SNOW_GROUPS = ("snow", "cover")
MAX_BODY = 64 * 1024


def canonical_day(raw: str) -> date:
    result = date.fromisoformat(raw)
    if result.isoformat() != raw:
        raise ValueError("Expected YYYY-MM-DD")
    return result


def train(source: Path, cutoff: date) -> dict:
    """Fit the existing historical study method through one explicit cutoff."""
    pooled = defaultdict(list)
    by_snow = defaultdict(list)
    seen = set()
    latest = None
    source_bytes = source.read_bytes()
    with StringIO(source_bytes.decode("utf-8-sig"), newline="") as stream:
        reader = csv.DictReader(stream)
        if tuple(reader.fieldnames or ()) != snow_adjust.FIELDS:
            raise ValueError(f"Expected {snow_adjust.FIELDS}")
        for row in reader:
            day = canonical_day(row["date"])
            if day > cutoff:
                continue
            site = row["location_id"]
            hour = int(row["hour"])
            key = day, site, hour
            if key in seen or site not in SITE_IDS or hour not in range(24) or None in row:
                raise ValueError(f"Invalid or duplicate training slot {key}")
            seen.add(key)
            actual, chronos, mm, snowfall, depth = (
                snow_adjust.value(row[field]) for field in snow_adjust.FIELDS[3:]
            )
            rain, group = snow_adjust.weather_class(mm, snowfall, depth)
            if hour < 5 or actual is None or chronos is None or rain is None:
                continue
            latest = day if latest is None else max(day, latest)
            ratio = (actual + 10) / (chronos + 10)
            pooled[site, rain].append(ratio)
            if group in SNOW_GROUPS:
                by_snow[site, rain, group].append(ratio)
    if latest is None:
        raise ValueError("Training input has no usable observations through the cutoff")

    coefficients = {}
    for (site, rain, group), values in sorted(by_snow.items()):
        base = snow_adjust.factor(pooled[site, rain], 1.)
        adjusted = snow_adjust.factor(values, base)
        coefficients.setdefault(site, {}).setdefault(rain, {})[group] = {
            "rain_only": base, "rain_snow": adjusted, "snow_slots": len(values),
        }
    return {
        "version": VERSION,
        "training_cutoff": cutoff.isoformat(),
        "latest_training_observation": latest.isoformat(),
        "source_sha256": hashlib.sha256(source_bytes).hexdigest(),
        "sites": list(SITE_IDS),
        "coefficients": coefficients,
    }


def source_urls(prior: date) -> dict[str, str]:
    return {
        "forecast": (
            "https://single-runs-api.open-meteo.com/v1/forecast"
            "?latitude=36.70&longitude=137.21&models=ecmwf_ifs"
            f"&run={prior}T00:00&hourly=precipitation,snowfall,temperature_2m&forecast_days=2"
        ),
        "depth": f"https://www.jma.go.jp/bosai/amedas/data/point/55102/{prior:%Y%m%d}_15.json",
    }


def capture(url: str, clock) -> dict | None:
    try:
        with urlopen(url, timeout=8) as response:
            if response.geturl() != url:
                raise ValueError("Unexpected weather source redirect")
            raw = response.read(MAX_BODY + 1)
    except HTTPError as error:
        if error.code == 404:
            return None
        if error.code == 400 and b"not available" in error.read(4096).lower():
            return None
        raise
    if not raw or len(raw) > MAX_BODY:
        raise ValueError("Unexpected weather response size")
    return {
        "url": url,
        "fetched_at_jst": clock().astimezone(JST).isoformat(timespec="milliseconds"),
        "raw": raw.decode("utf-8"),
        "sha256": hashlib.sha256(raw).hexdigest(),
    }


def collect(prior: date, clock) -> dict:
    return {name: capture(url, clock) for name, url in source_urls(prior).items()}


def read_receipt(receipt, url: str, earliest: datetime, now: datetime) -> dict | None:
    if receipt is None:
        return None
    raw = receipt["raw"].encode("utf-8")
    fetched = datetime.fromisoformat(receipt["fetched_at_jst"])
    if (receipt["url"] != url or len(raw) > MAX_BODY
            or receipt["sha256"] != hashlib.sha256(raw).hexdigest()
            or fetched.utcoffset() is None or not earliest <= fetched <= now
            or fetched.astimezone(JST).date() != now.astimezone(JST).date()):
        raise ValueError("Weather receipt is invalid or falls outside the issue window")
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("Unexpected weather response")
    return data


def numeric(value):
    if value is not None and (type(value) not in (int, float) or not math.isfinite(value) or value < 0):
        raise ValueError("Expected finite nonnegative counts and weather values, or null")
    return value


def smooth(values: list) -> list:
    result = []
    for hour, center in enumerate(values):
        if center is None:
            result.append(None)
        else:
            previous = values[hour - 1] if hour > 0 else None
            after = values[hour + 1] if hour < 23 else None
            window = [center if value is None else value for value in (previous, center, center, after)]
            result.append(round(sum(window) / 4, 5))
    return result


def weather_values(weather: dict, prior: date, now: datetime) -> tuple[list, list, float | None]:
    urls = source_urls(prior)
    init = datetime.combine(prior, time(0), timezone.utc)
    observed_at = datetime.combine(prior, time(15), JST)
    forecast = read_receipt(weather["forecast"], urls["forecast"], init, now)
    depth = read_receipt(weather["depth"], urls["depth"], observed_at, now)
    snow_depth = None
    if depth is not None:
        row = depth.get(observed_at.strftime("%Y%m%d%H%M%S"))
        if row is not None:
            if (row.get("prefNumber"), row.get("observationNumber")) != (55, 102):
                raise ValueError("Expected Toyama AMeDAS station 55102")
            snow_depth = _measurement(row.get("snow"), nonnegative=True)
    if forecast is None:
        return [None] * 24, [None] * 24, snow_depth

    units, hourly = forecast["hourly_units"], forecast["hourly"]
    timeline = [(init + i * HOUR).strftime("%Y-%m-%dT%H:%M") for i in range(48)]
    if (forecast["utc_offset_seconds"] != 0
            or not abs(forecast["latitude"] - 36.70) < .1
            or not abs(forecast["longitude"] - 137.21) < .1
            or units["precipitation"] != "mm" or units["snowfall"] != "cm"
            or hourly["time"] != timeline):
        raise ValueError("Wrong ECMWF IFS model origin, hourly timeline or units")
    values = []
    for key in ("precipitation", "snowfall"):
        series = hourly[key]
        if not isinstance(series, list) or len(series) != len(timeline):
            raise ValueError(f"Wrong hourly axis for {key}")
        # Prev D at 16:00 UTC ends the target's 00 JST hour.
        values.append(smooth([numeric(value) for value in series[16:40]]))
    return values[0], values[1], snow_depth


def snow_multiplier(bundle: dict, site: str, rain: str | None, group: str, hour: int) -> float:
    if hour < 5 or group not in SNOW_GROUPS:
        return 1.
    row = bundle["coefficients"].get(site, {}).get(rain, {}).get(group)
    if row is None:
        return 1.
    base, adjusted = row["rain_only"], row["rain_snow"]
    if not (.4 <= base <= 2 and .4 <= adjusted <= 2):
        raise ValueError("Invalid snow model multiplier")
    # Remove the rain-only multiplier from the ratio because the upstream forecast
    # has already applied a precipitation adjustment.
    return adjusted / base


def predict(bundle: dict, request: dict, clock=lambda: datetime.now(JST)) -> dict:
    day = canonical_day(request["day"])
    prior = day - timedelta(days=1)
    now = clock()
    if now.utcoffset() is None or now.astimezone(JST).date() != prior:
        raise ValueError("Snow forecasts must be issued on the JST day before the target")
    if (bundle["version"] != VERSION or bundle["sites"] != list(SITE_IDS)
            or not canonical_day(bundle["latest_training_observation"])
            <= canonical_day(bundle["training_cutoff"]) <= day - timedelta(days=2)):
        raise ValueError("Snow model uses an unexpected version, location grid or training cutoff")

    base = request["base"]
    if not isinstance(base, dict) or set(base) != set(SITE_IDS):
        raise ValueError("Snow prediction requires the 27-location base forecast grid")
    if type(request.get("offline", False)) is not bool:
        raise ValueError("offline must be a boolean")
    weather = request.get("weather_inputs")
    if weather is None:
        weather = ({"forecast": None, "depth": None} if request.get("offline") else collect(prior, clock))
    now = clock()
    if now.utcoffset() is None or now.astimezone(JST).date() != prior:
        raise ValueError("JST date changed during weather acquisition")
    precipitation, snowfall, depth = weather_values(weather, prior, now)
    groups = [snow_adjust.weather_class(mm, snow, depth) for mm, snow in zip(precipitation, snowfall, strict=True)]
    rows = []
    for site in SITE_IDS:
        if not isinstance(base[site], list) or len(base[site]) != 24:
            raise ValueError(f"Expected 24 base forecasts for {site}")
        for hour, ((rain, group), count) in enumerate(zip(groups, base[site], strict=True)):
            count = numeric(count)
            multiplier = snow_multiplier(bundle, site, rain, group, hour)
            rows.append({
                "location_id": site, "hour": hour, "base": count, "group": group,
                "factor": multiplier, "latest": None if count is None else count * multiplier,
            })
    has_weather = any(group in ("bare", "snow", "cover") for _, group in groups[5:])
    return {
        "status": "published" if has_weather else "no_weather",
        "day": day.isoformat(),
        "method": VERSION,
        "weather_inputs": weather,
        "attribution": ["Open-Meteo / ECMWF IFS, CC BY 4.0", "JMA Toyama AMeDAS 55102"],
        "forecast_mm_smoothed": precipitation,
        "forecast_snow_cm_smoothed": snowfall,
        "previous_depth_cm": depth,
        "rows": rows,
    }


def main(argv=None) -> None:
    argv = sys.argv[1:] if argv is None else argv
    parser = argparse.ArgumentParser(description=__doc__)
    if argv and argv[0] == "train":
        parser.add_argument("--input", type=Path, required=True)
        parser.add_argument("--cutoff", type=canonical_day, required=True)
        parser.add_argument("--output", type=Path, required=True)
        args = parser.parse_args(argv[1:])
        model = train(args.input, args.cutoff)
        with args.output.open("x", encoding="utf-8") as file:
            json.dump(model, file, allow_nan=False, separators=(",", ":"))
            print(file=file)
    else:
        parser.add_argument("model", type=Path)
        args = parser.parse_args(argv)
        result = predict(json.loads(args.model.read_text(encoding="utf-8")), json.load(sys.stdin))
        json.dump(result, sys.stdout, allow_nan=False, ensure_ascii=False, separators=(",", ":"))
        print()


if __name__ == "__main__":
    main()
