"""Select Toyama JMA MSM forecast runs saved from Open-Meteo Single Runs.

This is an offline research adapter. Replay is opt-in because an archived
initialisation time alone cannot prove publication by the issue deadline.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

UTC = timezone.utc
JST = timezone(timedelta(hours=9))
HOUR = timedelta(hours=1)
DAY = timedelta(days=1)


def source_url(run: datetime) -> str:
    return ("https://single-runs-api.open-meteo.com/v1/forecast?"
            "latitude=36.7&longitude=137.21&hourly=precipitation"
            f"&run={run:%Y-%m-%dT%H:%M}&models=jma_msm&forecast_days=2")


def read_run(path: Path, run: datetime, replay: bool) -> tuple[dict, list[float | None]] | None:
    receipt = json.loads(path.with_suffix(".meta").read_text())
    raw = path.read_bytes()
    if receipt["url"] != source_url(run) or hashlib.sha256(raw).hexdigest() != receipt["sha256"]:
        raise ValueError(f"Wrong forecast version or content digest for {path}")
    fetched = datetime.fromisoformat(receipt["fetched"])
    if fetched.tzinfo is None or fetched < run:
        raise ValueError(f"Invalid receipt time for {path}")
    cutoff = datetime.combine(run.date(), time(21), JST)
    if run > cutoff or (not replay and fetched > cutoff):
        return None
    data = json.loads(raw)
    if (data["utc_offset_seconds"] != 0 or data["hourly_units"]["precipitation"] != "mm"
            or not (36.65 <= data["latitude"] <= 36.75 and 137.16 <= data["longitude"] <= 137.26)):
        raise ValueError(f"Unexpected forecast grid, units or offset in {path}")
    hourly = data["hourly"]
    if not hourly["time"]:
        raise ValueError(f"No forecast axis in {path}")
    by_end = {}
    for i, (stamp, mm) in enumerate(zip(hourly["time"], hourly["precipitation"], strict=True)):
        end = run + i * HOUR
        if stamp != end.strftime("%Y-%m-%dT%H:%M"):
            raise ValueError(f"Unexpected or duplicate UTC hour in {path}")
        if mm is not None and (type(mm) not in (int, float) or not math.isfinite(mm) or mm < 0):
            raise ValueError(f"Invalid precipitation in {path}")
        by_end[end] = mm
    midnight = datetime.combine(run.date() + DAY, time.min, JST)
    # Precipitation is the preceding hour's sum. 23:00 uses next midnight.
    values = [by_end.get(midnight + (h + 1) * HOUR) for h in range(24)]
    return receipt, values


def build(root: Path, output: Path, first: date, last: date, replay: bool) -> None:
    if last < first:
        raise ValueError("Reversed target range")
    rows, versions = [], {}
    for n in range((last - first).days + 1):
        target = first + n * DAY
        day = target - DAY
        for hour in (6, 3, 0):
            run = datetime.combine(day, time(hour), UTC)
            path = root / f"{hour:02d}" / f"{day}.json"
            if not path.exists():
                continue
            selected = read_run(path, run, replay)
            if selected is None or all(v is None for v in selected[1]):
                continue
            receipt, values = selected
            versions[str(target)] = {**receipt, "run_utc": run.isoformat()}
            rows.extend((target, h, min(1., mm)) for h, mm in enumerate(values) if mm is not None)
            break
    if not rows:
        raise ValueError("No eligible runs. Check receipts and issue times.")
    with output.open("w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["date", "hour", "rain"])
        writer.writerows(rows)
    output.with_suffix(".runs.json").write_text(json.dumps({
        "mode": "archive_replay" if replay else "received_by_cutoff",
        "source": "Open-Meteo, JMA MSM, CC BY 4.0",
        "first": str(first), "last": str(last), "rows": len(rows),
        "sha256": hashlib.sha256(output.read_bytes()).hexdigest(),
        "versions": versions,
    }, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--first", type=date.fromisoformat, required=True)
    parser.add_argument("--last", type=date.fromisoformat, required=True)
    parser.add_argument("--replay", action="store_true", help="Include archived runs fetched after issue")
    build(**vars(parser.parse_args()))
