"""Save a separate noon weather trial. Never modify the original intraday issue."""
import argparse
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path

from .amedas_now import read_morning
from .chronos import REVISION
from .morning_weather import TRAIN, fit, load_slots, mornings, predict
from .weather_obs import JST, read_obsdl


def trial(baseline, fitted, snapshot, receipt, issued):
    if issued.utcoffset() is None:
        raise ValueError("Timezone required")
    issued = issued.astimezone(JST)
    day = issued.date()
    if issued.hour != 12 or day <= TRAIN[1]:
        raise ValueError("This trial is issued in the noon hour JST after the training period")
    if receipt["sha256"] != sha256(snapshot.read_bytes()).hexdigest():
        raise ValueError("AMeDAS snapshot hash mismatch")
    fetched = datetime.fromisoformat(receipt["fetched"])
    samples = read_morning(snapshot, fetched, issued)
    weather = mornings(samples).get(day)
    if not weather or "rain_temp" not in weather.groups():
        raise ValueError("No complete morning precipitation and temperature observations")
    origin = datetime.fromisoformat(baseline["issued_at_jst"])
    if (baseline["kind"] != "intraday" or origin.utcoffset() is None or origin > issued
            or origin.astimezone(JST).date() != day or baseline["target_day_jst"] != day.isoformat()
            or baseline["metadata"]["model"] != "amazon/chronos-3-mini"
            or baseline["metadata"].get("revision") != REVISION
            or any(row["passing_count"] is not None for row in baseline["hourly"])):
        raise ValueError("Expected an available same-day Chronos-3 Mini issue")
    rows = []
    seen = set()
    for row in baseline["rows"]:
        loc, count = row["location_id"], row["predicted_count"]
        t = datetime.fromisoformat(row["target_at_jst"])
        if t.utcoffset() is None or t.minute or t.second or t.microsecond or t.astimezone(JST).date() != day:
            raise ValueError("Invalid target hour")
        if (loc, t) in seen:
            raise ValueError("Duplicate forecast")
        seen.add((loc, t))
        if t <= issued or count is None:
            continue
        forecasts = predict(fitted, loc, t.astimezone(JST).hour, count, weather)
        rows.append({"location_id": loc, "target_at_jst": t.isoformat(), **forecasts})
    if not rows:
        raise ValueError("No forecast targets")
    return {"kind": "weather_experiment", "issued_at_jst": issued.isoformat(),
            "baseline_issued_at_jst": origin.isoformat(), "baseline_input_id": baseline["input_id"],
            "station": "55102", "weather_receipt": receipt, "observations": samples, "rows": rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("input", "intraday", "amedas", "receipt", "output"):
        parser.add_argument("--" + option, type=Path, required=True)
    parser.add_argument("--obsdl", nargs="+", type=Path, required=True)
    args = parser.parse_args()
    history = mornings(row for path in args.obsdl for row in read_obsdl(path))
    fitted = fit(load_slots(args.input), history)
    baseline = json.loads(args.intraday.read_bytes())
    receipt = json.loads(args.receipt.read_bytes())
    result = trial(baseline, fitted, args.amedas, receipt, datetime.now(JST))
    result["training_sha256"] = sha256(args.input.read_bytes()).hexdigest()
    result["obsdl_sha256"] = [sha256(path.read_bytes()).hexdigest() for path in args.obsdl]
    with args.output.open("x", encoding="utf8") as stream:
        json.dump(result, stream, ensure_ascii=False, allow_nan=False, indent=2)


if __name__ == "__main__":
    main()
