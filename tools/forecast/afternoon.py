"""Test archived hourly precipitation forecasts in addition to morning observations."""
import argparse
import csv
from collections import defaultdict
from datetime import date, datetime
from hashlib import sha256
import json
from pathlib import Path
from statistics import median

from .afternoon_run import read_run
from .morning_weather import EVALUATIONS, TRAIN, SHRINK, Morning, fit, load_slots, mornings, predict, summarize
from .noon_trial import trial
from .weather_obs import JST, read_obsdl

PERIODS = {**EVALUATIONS, "summer": (date(2026, 6, 1), date(2026, 7, 31))}
MODELS = ("chronos", "calibrated", "combined", "forecast_only", "morning_forecast")
PARENTS = {"forecast_only": "calibrated", "morning_forecast": "combined"}


def buckets(location, hour, morning, mm):
    if mm is None:
        return
    band = 0 if mm < 0.1 else 1 if mm < 0.5 else 2
    key = (location, hour < 17, band)
    yield "forecast_only", key
    if morning.rain_mm is not None:
        yield "morning_forecast", (*key, morning.rain_mm >= 0.5)


def train(slots, weather, runs):
    """Estimate residual ratios only within TRAIN, separately for each parent."""
    history = [s for s in slots if TRAIN[0] <= s.day <= TRAIN[1]]
    prior = fit(history, weather)
    samples = defaultdict(list)
    for s in history:
        morning = weather.get(s.day, Morning())
        base = predict(prior, s.location, s.hour, s.chronos, morning)
        for name, key in buckets(s.location, s.hour, morning, runs.get(s.day, {}).get(s.hour)):
            samples[key].append((s.actual + 10) / (base[PARENTS[name]] + 10))
    factors = {}
    for key, values in samples.items():
        n = len(values)
        scale = 1 + (median(values) - 1) * n / (n + SHRINK)
        factors[key] = max(0.65, min(1.35, scale))
    return prior, factors


def extend(factors, base, location, hour, morning, mm):
    extra = {name: base[parent] for name, parent in PARENTS.items()}
    for name, key in buckets(location, hour, morning, mm):
        if key in factors:
            extra[name] = max(0., (extra[name] + 10) * factors[key] - 10)
    return {"forecast_mm": mm, **extra}


def archived_runs(slots, folder):
    runs = {}
    missing = []
    for day in sorted({s.day for s in slots}):
        if not (folder / f"{day}.json").exists() and not (folder / f"{day}.meta").exists():
            missing.append(str(day))
            continue
        runs[day] = read_run(folder, day)
    if not any(TRAIN[0] <= day <= TRAIN[1] for day in runs):
        raise ValueError("No archived runs for training")
    return runs, missing


def issue(inputs, obsdl, folder, intraday, amedas, receipt):
    slots = [s for s in read_inputs(inputs) if TRAIN[0] <= s.day <= TRAIN[1]]
    weather = mornings(r for path in obsdl for r in read_obsdl(path))
    runs, missing = archived_runs(slots, folder)
    prior, factors = train(slots, weather, runs)
    now = datetime.now(JST)
    result = trial(json.loads(intraday.read_bytes()), prior, amedas, json.loads(receipt.read_bytes()), now)
    day = now.date()
    morning = mornings(result["observations"])[day]
    fc = read_run(folder, day, issued_at=now)
    if missing:
        result["missing_training_runs"] = missing
    result["kind"] = "afternoon_weather_experiment"
    result["forecast_receipt"] = json.loads((folder / f"{day}.meta").read_bytes())
    result["training_sha256"] = [sha256(path.read_bytes()).hexdigest() for path in inputs]
    result["obsdl_sha256"] = [sha256(path.read_bytes()).hexdigest() for path in obsdl]
    result["run_sha256"] = {str(d): sha256((folder / f"{d}.json").read_bytes()).hexdigest() for d in runs}
    for r in result["rows"]:
        hour = datetime.fromisoformat(r["target_at_jst"]).astimezone(JST).hour
        r.update(extend(factors, r, r["location_id"], hour, morning, fc[hour]))
    if all(r["forecast_mm"] is None for r in result["rows"]):
        raise ValueError("No precipitation forecasts for the requested hours")
    issued = datetime.now(JST)
    if issued.date() != day or issued.hour != 12:
        raise ValueError("Noon issuance window closed")
    result["issued_at_jst"] = issued.isoformat()
    return result


def read_inputs(paths):
    seen = set()
    for path in paths:
        for row in load_slots(path):
            key = row.day, row.location, row.hour
            if key in seen:
                raise ValueError(f"Duplicate forecast slot across inputs: {key}")
            seen.add(key)
            yield row


def evaluate(slots, weather, runs, destination):
    slots = list(slots)
    prior, factors = train(slots, weather, runs)
    groups = defaultdict(list)
    with destination.open("x", newline="", encoding="utf-8") as stream:
        output = csv.writer(stream)
        output.writerow(["period", "date", "location_id", "hour", "rain_mm", "forecast_mm", "actual", *MODELS])
        for s in slots:
            period = next((p for p, (lo, hi) in PERIODS.items() if lo <= s.day <= hi), None)
            if not period:
                continue
            w = weather.get(s.day, Morning())
            mm = runs.get(s.day, {}).get(s.hour)
            values = predict(prior, s.location, s.hour, s.chronos, w)
            values.update(extend(factors, values, s.location, s.hour, w, mm))
            output.writerow([period, s.day, s.location, s.hour, w.rain_mm, mm, s.actual,
                             *(values[key] for key in MODELS)])
            tags = ["all", s.period]
            if mm is None:
                tags.append("missing_forecast")
            elif w.rain_mm is not None:
                am = "wet" if w.rain_mm >= 0.5 else "low"
                pm = "wet" if mm >= 0.5 else "low"
                tags.append(f"{am}_to_{pm}")
            for tag in tags:
                groups[period, tag].append((s, values))
                groups["pooled", tag].append((s, values))
    tags = ("all", "afternoon", "evening", "low_to_low", "low_to_wet", "wet_to_low", "wet_to_wet",
            "missing_forecast")
    result = {}
    for period in (*PERIODS, "pooled"):
        result[period] = {}
        for tag in tags:
            scores = summarize(groups[period, tag], models=MODELS, reference="combined", candidate="morning_forecast")
            if "gain_vs_combined_ci95" in scores:
                scores["gain_vs_morning_ci95"] = scores.pop("gain_vs_combined_ci95")
            if tag == "all" and scores["slots"]:
                other = summarize(groups[period, tag], models=MODELS, reference="forecast_only",
                                  candidate="morning_forecast")
                scores["gain_vs_forecast_only_ci95"] = other["gain_vs_forecast_only_ci95"]
            result[period][tag] = scores
    return result


def replay(inputs, obsdl, folder, destination):
    slots = list(read_inputs(inputs))
    weather = mornings(r for path in obsdl for r in read_obsdl(path))
    runs, missing = archived_runs(slots, folder)
    destination.mkdir(parents=True, exist_ok=False)
    report = evaluate(slots, weather, runs, destination / "forecasts.csv")
    report["missing_runs"] = missing
    (destination / "metrics.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("replay", "issue"))
    parser.add_argument("--input", type=Path, nargs="+", required=True)
    parser.add_argument("--obsdl", type=Path, nargs="+", required=True)
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    for flag in ("intraday", "amedas", "receipt"):
        parser.add_argument("--" + flag, type=Path)
    args = parser.parse_args()
    live = (args.intraday, args.amedas, args.receipt)
    if args.mode == "replay":
        if any(live):
            parser.error("Replay takes only historical inputs")
        replay(args.input, args.obsdl, args.runs, args.output)
    else:
        if not all(live):
            parser.error("Issue requires --intraday, --amedas and --receipt")
        result = issue(args.input, args.obsdl, args.runs, *live)
        with args.output.open("x", encoding="utf8") as stream:
            json.dump(result, stream, ensure_ascii=False, allow_nan=False, indent=2)


if __name__ == "__main__":
    main()
