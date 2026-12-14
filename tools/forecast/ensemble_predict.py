"""Replay the October–December study with one pinned offline CPU model."""
import argparse
from datetime import timedelta
from hashlib import file_digest
import json
from pathlib import Path
from types import SimpleNamespace

import pandas as pd

from . import chronos


def replay(frame, predictor, days):
    keys = ["date", "location_id", "hour"]
    counts = frame.set_index(keys, verify_integrity=True).actual.dropna().to_dict()
    sites = sorted(frame.location_id.unique())
    first = frame.date.min()
    for day in days:
        history = SimpleNamespace(
            first_day=first, available_through=day - timedelta(days=2),
            count=lambda site, date, hour: counts.get((date, site, hour)),
        )
        for (site, hour), value in predictor(history, day, sites).items():
            yield day, site, hour, value


def digest(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--model", choices=["small", "mini"], default="small")
    args = parser.parse_args()
    frame = pd.read_csv(args.input, dtype={"location_id": "string"}, parse_dates=["date"])
    revision = chronos.SMALL_REVISION if args.model == "small" else chronos.REVISION
    model = chronos.make_chronos(revision)
    days = pd.date_range("2026-10-01", "2026-12-12")
    result = pd.DataFrame(replay(frame, model, days), columns=["date", "location_id", "hour", "chronos"])
    result.to_csv(args.output, index=False)
    args.output.with_suffix(".json").write_text(json.dumps({
        **model.metadata, "input_sha256": digest(args.input), "output_sha256": digest(args.output),
        "script_sha256": digest(Path(__file__)), "chronos_sha256": digest(Path(chronos.__file__)),
    }, indent=2) + "\n")
