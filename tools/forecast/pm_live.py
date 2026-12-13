"""Fit the research corrections once and issue afternoon forecasts from received weather."""

import argparse
from collections import defaultdict
from dataclasses import asdict
from datetime import date, datetime, timedelta
from hashlib import sha256
import json
import math
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from urllib.request import HTTPRedirectHandler, Request, build_opener

import lightgbm as lgb
import numpy as np

from .afternoon import archived_runs, extend, read_inputs, train
from .afternoon_run import RUN_HOST, RUN_PATH, read_run
from .amedas_now import read_morning
from .morning_weather import Morning, TRAIN, mornings, predict
from .route_pairs import SITES as ROUTE_SITES, load_pairs, share
from .route_share import FEATURES, FIT, PARAMS, ROUNDS, allocate, features
from .site_weights import FIT_FROM, FIT_THROUGH, Fit, apply_alpha, fit as fit_strength, read_inputs as read_strength
from .weather_obs import JST, read_obsdl

VERSION = "toyama-afternoon-v1"
HOURS = range(13, 24)
SITES = tuple(f"{i:02d}" for i in range(1, 28))
MAX_RESPONSE = 64 * 1024
# Observed setting of the camera, as classified in the roof and route study.
GROUPS = {
    "station_interior": ("06", "07"),
    "north_station_plaza": ("03", "04", "05"),
    "underpass": ("08",),
    "maroot_side": ("09", "10"),
    "station_south_building_front": ("11", "12", "13"),
    "outdoor_plaza": ("01",),
    "roof_edge": ("17", "19", "20"),
    "roof_interior": ("18", "21", "22"),
}
SITE_GROUP = {site: group for group, sites in GROUPS.items() for site in sites}


def file_hash(path):
    with path.open("rb") as file:
        return sha256(file.read()).hexdigest()


def fit_bundle(args):
    slots = [row for row in read_inputs(args.input) if TRAIN[0] <= row.day <= TRAIN[1]]
    weather = mornings(row for path in args.obsdl for row in read_obsdl(path))
    runs, missing = archived_runs(slots, args.runs)
    prior, factors = train(slots, weather, runs)

    _, strength_rows = read_strength(args.strength)
    strengths = defaultdict(dict)
    for site, method, _, count, _, alpha in fit_strength(strength_rows):
        if site in SITES and count:
            strengths[site][method] = alpha

    grouped = defaultdict(Fit)
    for row in strength_rows:
        group = SITE_GROUP.get(row.location)
        if group and FIT_FROM <= row.day <= FIT_THROUGH and row.has_weather:
            grouped[group].update(row)
    group_alpha = {group: next(alpha for name, _, _, _, alpha in stats.weights(shrink=True)
                               if name == "morning_forecast") for group, stats in grouped.items()}

    route_weather = {}
    route_rows = [row for row in load_pairs(args.route, weather_by_slot=route_weather)
                  if FIT[0] <= row.day <= FIT[1]]
    if not route_rows:
        raise ValueError("No paired route training forecasts")
    columns = FEATURES["context"]
    rows = [features(row, route_weather) for row in route_rows]
    y = [share(row.actual) for row in route_rows]
    dataset = lgb.Dataset(matrix(rows, columns), label=y, feature_name=list(columns))
    route_model = lgb.train(PARAMS, dataset, num_boost_round=ROUNDS)

    return {
        "version": VERSION, "sites": SITES,
        "morning": [[*key, *value] for key, value in sorted(prior.items())],
        "forecast": [[list(key), value] for key, value in sorted(factors.items(), key=lambda item: repr(item[0]))],
        "site_alpha": strengths, "group_alpha": group_alpha,
        "route_model": route_model.model_to_string(), "route_slots": len(route_rows),
        "training_periods": {"weather": list(map(str, TRAIN)), "strength": list(map(str, (FIT_FROM, FIT_THROUGH))),
                             "route": list(map(str, FIT))},
        "source_sha256": {
            **{key: [file_hash(path) for path in getattr(args, key)]
               for key in ("input", "obsdl", "strength", "route")},
            "ifs_forecasts": {str(day): file_hash(args.runs / f"{day}.json") for day in runs},
        },
        "missing_training_runs": list(map(str, missing)),
        "versions": {"lightgbm": lgb.__version__, "numpy": np.__version__},
    }


def matrix(rows, columns):
    return np.array([[row[column] for column in columns] for row in rows], dtype=np.float64)


def urls(day):
    return {
        "amedas": f"https://www.jma.go.jp/bosai/amedas/data/point/55102/{day:%Y%m%d}_09.json",
        "ifs": (f"https://{RUN_HOST}{RUN_PATH}?latitude=36.70&longitude=137.21"
                f"&models=ecmwf_ifs&run={day - timedelta(days=1)}T12:00"
                "&hourly=precipitation,snowfall,temperature_2m&forecast_days=2"),
    }


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def receive(url, now):
    request = Request(url, headers={"User-Agent": "ToyamaPulseForecast/1.0", "Accept": "application/json"})
    with build_opener(NoRedirect).open(request, timeout=5) as response:
        raw = response.read(MAX_RESPONSE + 1)
    if len(raw) > MAX_RESPONSE:
        raise ValueError("Weather response is too large")
    return {"url": url, "fetched": now().isoformat(), "raw": raw.decode("utf-8"), "sha256": sha256(raw).hexdigest()}


def weather_for(day, issued, sources):
    measured = Morning()
    forecast = dict.fromkeys(HOURS)
    observations = []
    expected = urls(day)
    with TemporaryDirectory() as folder:
        path = Path(folder) / f"{day}.json"
        for kind, receipt in sources.items():
            if kind not in expected or receipt["url"] != expected[kind]:
                raise ValueError("Unexpected weather input URL")
            raw = receipt["raw"].encode("utf-8")
            if len(raw) > MAX_RESPONSE or sha256(raw).hexdigest() != receipt["sha256"]:
                raise ValueError("Weather receipt digest or size mismatch")
            path.write_bytes(raw)
            if kind == "amedas":
                observations = read_morning(path, datetime.fromisoformat(receipt["fetched"]), issued)
                measured = mornings(observations).get(day, Morning())
            else:
                path.with_suffix(".meta").write_text(json.dumps({key: receipt[key]
                                                                  for key in ("url", "fetched", "sha256")}))
                forecast = read_run(Path(folder), day, issued_at=issued)
    return measured, forecast, observations


def load_baseline(chronos):
    if not isinstance(chronos, dict) or sorted(chronos) != list(SITES):
        raise ValueError("Expected all 27 locations")
    for counts in chronos.values():
        if not isinstance(counts, list) or len(counts) != 24:
            raise ValueError("Expected Chronos for 24 hours")
        if any(value is not None and (type(value) not in (int, float) or not math.isfinite(value) or value < 0)
               for value in counts):
            raise ValueError("Invalid Chronos count")
    return chronos


def weather_rows(bundle, baseline, measured, forecast):
    prior = {(site, period, name, tuple(bucket)): (ratio, n)
             for site, period, name, bucket, ratio, n in bundle["morning"]}
    factors = {tuple(key): value for key, value in bundle["forecast"]}
    rows = {}
    for site in SITES:
        values = baseline[site]
        group = SITE_GROUP.get(site)
        for hour in HOURS:
            count = values[hour]
            row = dict(location_id=site, hour=hour, chronos=count, weather=count, roof=count, latest=count,
                       setting=group, weather_method=None, route_share=None, method="chronos")
            rows[site, hour] = row
            if count is None:
                continue
            mm = forecast[hour]
            if mm is None and not (measured.rain_mm is not None or measured.temp_c is not None
                                  or measured.depth_cm is not None):
                continue
            base = predict(prior, site, hour, count, measured)
            if mm is None:
                method, corrected, alpha = "morning", base["combined"], 1.
            else:
                method = "morning_forecast" if measured.rain_mm is not None else "forecast_only"
                corrected = extend(factors, base, site, hour, measured, mm)[method]
                alpha = bundle["site_alpha"].get(site, {}).get(method, 1.)
            group_alpha = bundle["group_alpha"].get(group, alpha) if method == "morning_forecast" else alpha
            weather_count = apply_alpha(base["calibrated"], corrected, alpha)
            roof_count = apply_alpha(base["calibrated"], corrected, group_alpha)
            row.update(weather=weather_count, roof=roof_count, latest=roof_count,
                       method="roof" if alpha != group_alpha else "weather", weather_method=method)
    return rows


def apply_routes(bundle, rows, day, measured, forecast):
    if measured.rain_mm is None:
        return 0
    weather = {(day, hour): mm for hour, mm in forecast.items()}
    columns = FEATURES["context"]
    # features() consumes only day, hour, morning_mm, forecast_mm and Chronos counts.

    slots, inputs = [], []
    for hour, mm in forecast.items():
        pair = [rows[site, hour] for site in ROUTE_SITES]
        counts = tuple(row["chronos"] for row in pair)
        if mm is not None and None not in counts and sum(counts) > 0:
            slot = SimpleNamespace(day=day, hour=hour, forecast_mm=mm, morning_mm=measured.rain_mm, chronos=counts)
            slots.append(pair)
            inputs.append(features(slot, weather))
    if not slots:
        return 0
    model = lgb.Booster(model_str=bundle["route_model"])
    if model.feature_name() != list(columns):
        raise ValueError("Unexpected route model feature order")
    results = model.predict(matrix(inputs, columns), num_threads=1)
    for pair, estimate in zip(slots, results, strict=True):
        if not math.isfinite(estimate):
            raise ValueError("Non-finite route share")
        fraction = min(1., max(0., float(estimate)))
        for row, count in zip(pair, allocate(tuple(row["roof"] for row in pair), fraction), strict=True):
            row.update(latest=count, method="route", route_share=fraction)
    return len(slots)


def issue(bundle, request, now=lambda: datetime.now(JST), fetch=receive):
    day = date.fromisoformat(request["day"])
    if day.isoformat() != request["day"] or day <= max(FIT[1], FIT_THROUGH, TRAIN[1]):
        raise ValueError("Invalid forecast day or model training period overlap")
    if bundle["version"] != VERSION or tuple(bundle["sites"]) != SITES:
        raise ValueError("Unexpected afternoon model bundle")
    baseline = load_baseline(request["chronos"])
    start = now().astimezone(JST)
    if start.date() != day or start.hour != 12:
        raise ValueError("The afternoon forecast can be computed during the noon hour in JST")
    if type(request["offline"]) is not bool:
        raise ValueError("offline must be a boolean")
    supplied = request.get("weather_inputs", {})
    if not isinstance(supplied, dict) or not supplied.keys() <= urls(day).keys():
        raise ValueError("Unknown weather sources")
    receipts, errors = {}, {}
    for kind, url in urls(day).items():
        try:
            receipt = supplied.get(kind)
            if receipt is None and not request["offline"]:
                receipt = fetch(url, now)
            if receipt is not None:
                weather_for(day, now(), {kind: receipt})
                receipts[kind] = receipt
        except (OSError, KeyError, ValueError, TypeError, AttributeError) as error:
            errors[kind] = f"{type(error).__name__}: {str(error)[:240]}"
    issued = now().astimezone(JST)
    if issued.date() != day or issued.hour != 12:
        raise ValueError("Noon forecast window closed")
    measured, forecast, observations = weather_for(day, issued, receipts)
    rows = weather_rows(bundle, baseline, measured, forecast)
    route_slots = apply_routes(bundle, rows, day, measured, forecast)
    completed = now().astimezone(JST)
    if completed.date() != day or completed.hour != 12:
        raise ValueError("Noon forecast window closed")
    status = "published" if any(row["method"] != "chronos" for row in rows.values()) else "no_weather"
    return {
        "status": status, "rows": list(rows.values()), "weather_inputs": receipts, "errors": errors,
        "morning": asdict(measured), "observations": observations,
        "forecast_mm": forecast, "route_slots": route_slots, "model_version": VERSION,
        "attribution": {"observation": "JMA AMeDAS Toyama 55102",
                        "forecast": "Open-Meteo / ECMWF IFS, CC BY 4.0"},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    if sys.argv[1:2] == ["train"]:
        for option in ("input", "obsdl", "strength", "route"):
            parser.add_argument(f"--{option}", required=True, type=Path, nargs="+")
        for option in ("runs", "output"):
            parser.add_argument(f"--{option}", required=True, type=Path)
        args = parser.parse_args(sys.argv[2:])
        bundle = fit_bundle(args)
        with args.output.open("x", encoding="utf-8") as out:
            json.dump(bundle, out, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            out.write("\n")
    else:
        parser.add_argument("bundle", type=Path)
        args = parser.parse_args()
        result = issue(json.loads(args.bundle.read_bytes()), json.load(sys.stdin))
        json.dump(result, sys.stdout, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        print()


if __name__ == "__main__":
    main()
