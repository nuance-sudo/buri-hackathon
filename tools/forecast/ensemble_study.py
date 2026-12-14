"""Paired day-ahead replay for #69. Never reads or writes the publication ledger."""
import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

from . import chronos, ensemble_adjust, event_adjust, event_schedule
from . import rain_blend, rain_model, snow_adjust, snow_live
from .rain_model import KEYS, sha256

PERIODS = {
    "oct": ("2026-10-01", "2026-10-31"),
    "main": ("2026-11-01", "2026-12-05"),
    "last": ("2026-12-06", "2026-12-12"),
}
# At the first November issue, 31 October labels are still unavailable.
FIT_END = pd.Timestamp(PERIODS["main"][0]) - pd.Timedelta(days=rain_model.LABEL_DELAY)
WEIGHTS = (0, 25, 50, 75, 100)
MODELS = ["mean4", "mini", "small", "mini_reference", "small_reference",
          "mini_combined", "small_combined", "small_snow"]


def read_grid(path):
    return pd.read_csv(path, dtype={"location_id": "string"}, parse_dates=["date"])


def assemble(frame, rain, trees, mini, small):
    if (trees.date.min(), trees.date.max()) != (pd.Timestamp(PERIODS["oct"][0]),
                                                 pd.Timestamp(PERIODS["last"][1])):
        raise ValueError("Expected October 1 through December 12")
    trees = trees.reset_index(drop=True)
    history = frame.groupby(["location_id", "hour"]).actual
    weeks = pd.concat([history.shift(k) for k in rain_model.WEEKLY_LAGS], axis=1)
    data = frame[KEYS + ["actual"]].assign(week=weeks.iloc[:, 0], mean4=weeks.mean(axis=1),
                                          rain_bin=np.select([np.isnan(rain), rain >= .5],
                                                             ["missing", "wet"], default="dry"))
    result = trees[KEYS].merge(data, on=KEYS, validate="1:1")
    mini_mix = rain_blend.combine(frame, rain, trees, mini)
    small_mix = rain_blend.combine(frame, rain, trees, small)
    for name, mixed in (("mini", mini_mix), ("small", small_mix)):
        result[name] = mixed.chronos
        result[name + "_reference"] = mixed.reference
        result[name + "_combined"] = mixed.combined
    for weight in WEIGHTS:
        w = weight / 100
        result[f"tree_{weight}"] = (1 - w) * result.small + w * trees.baseline
        result[f"weather_{weight}"] = (1 - w) * small_mix.calibrated + w * small_mix.weather_only
    return result


def add_snow(rows, bundle, archive):
    latest = rows.date.min() - pd.Timedelta(days=rain_model.LABEL_DELAY)
    if bundle["version"] != snow_live.VERSION or pd.Timestamp(bundle["training_cutoff"]) > latest:
        raise ValueError("Check snow model version and training cutoff")

    def factor(row):
        day = archive.get(str(row.date.date()))
        if day is None:
            return "missing", 1.
        rain, group = snow_adjust.weather_class(day["forecast_mm_smoothed"][row.hour],
                                               day["forecast_snow_cm_smoothed"][row.hour],
                                               day["previous_depth_cm"])
        return group, snow_live.snow_multiplier(bundle, row.location_id, rain, group, row.hour)

    groups, multipliers = zip(*(factor(row) for row in rows[KEYS].itertuples()))
    rows["snow_group"] = groups
    rows["small_snow"] = rows.small_combined * multipliers


def common(rows, names):
    return rows.loc[rows.hour.between(5, 23)].dropna(subset=["actual", "week", *names])


def select(rows, models):
    fit = common(rows.loc[rows.date.between(PERIODS["oct"][0], FIT_END)], models)
    if fit.empty:
        raise ValueError("No October selection rows")
    mae = fit[models].sub(fit.actual, axis=0).abs().mean()
    return {"through": str(FIT_END.date()), "n": len(fit), "mae": mae.to_dict(),
            "best": mae.idxmin(), **{family: mae.filter(regex=f"^{family}_").idxmin()
                                     for family in ("tree", "weather")}}


def metrics(group, names):
    err = group[names].sub(group.actual, axis=0)
    denom = group.actual.sum()
    mae = err.abs().mean()
    return pd.DataFrame({
        "n": len(group), "actual_sum": denom, "mae": mae,
        "wape_pct": 100 * err.abs().sum() / denom if denom else np.nan,
        "bias": err.mean(), "mae_vs_mini_combined": mae - mae["mini_combined"],
    }).rename_axis("model").reset_index()


def evaluate(rows, names):
    tables = []
    for period, (first, last) in PERIODS.items():
        models = names + (["base"] if period == "main" and "base" in rows else [])
        dimensions = ["all", "location_id", "hour", "rain_bin", "snow_group", "date"]
        if period != "oct":
            models += ["small_strict", "small_published"]
            dimensions += ["game_strict", "game_published"]
        eligible = rows.loc[rows.date.between(first, last) & rows.hour.between(5, 23)]
        paired = common(eligible, names)
        if paired.empty or paired[models].isna().any().any():
            raise ValueError(f"Incomplete paired comparison for {period}")
        for key in dimensions:
            groups = [("all", paired)] if key == "all" else paired.groupby(key)
            for label, group in groups:
                total = len(eligible) if key == "all" else int((eligible[key] == label).sum())
                table = metrics(group, models)
                tables.append(table.assign(period=period, dimension=key, value=str(label),
                                           slots=total, coverage=len(group) / total))
    return pd.concat(tables, ignore_index=True)


def check_mini(table, original):
    """Fail if changes to alignment, calibration or filtering break the original comparison."""
    totals = table.loc[table.dimension == "all"].set_index(["period", "model"])
    for period, label in zip(PERIODS, ("selection", "validation", "last"), strict=True):
        prior = original["scores"][label]
        for name, key in (("mini", "chronos"), ("mini_reference", "reference"),
                          ("mini_combined", "combined")):
            score = totals.loc[(period, name)]
            if score.n != prior["n"] or not all(
                np.isclose(score[field], value, atol=1e-8, rtol=0)
                for field, value in prior["models"][key].items()
            ):
                raise ValueError(f"Mini replay mismatch for {period} and {name}")


def main(args):
    study = args.study
    files = {"input": study / "input.csv", "rain": study / "rain.csv",
             "trees": study / "predictions.csv", "chronos": study / "chrono.csv",
             "runs": study / "rain.runs.json"}
    receipt = study / "blend.metrics.json"
    original = json.loads(receipt.read_text())
    for key, path in files.items():
        if original["sha256"][key] != sha256(path):
            raise ValueError(f"Not the same {key} as the Mini replay")
    meta = args.small.with_suffix(".json")
    model = json.loads(meta.read_text())
    if (model["input_sha256"] != sha256(files["input"]) or model["output_sha256"] != sha256(args.small)
            or model["revision"] != chronos.SMALL_REVISION):
        raise ValueError("Small model or input mismatch")
    frame = rain_model.parse_input(files["input"])
    rows = assemble(frame, rain_model.read_rain(files["rain"], frame),
                    read_grid(files["trees"]), read_grid(files["chronos"]), read_grid(args.small))
    provenance = args.archive.with_name("provenance.json")
    receipt_snow = json.loads(provenance.read_text())
    if receipt_snow["inputs_sha256"] != sha256(args.archive):
        raise ValueError("Snow forecast input differs from its archive")
    archive = json.loads(args.archive.read_text())
    for day in archive:
        prior = str((pd.Timestamp(day) - pd.Timedelta(days=1)).date())
        weather = receipt_snow["days"][day]
        if (weather["ecmwf_ifs"]["run_utc"] != prior + "T00:00"
                or weather["jma_amedas"]["observed_at_jst"] != prior + "T15:00:00+09:00"):
            raise ValueError(f"Unexpected snow forecast cutoff for {day}")
    add_snow(rows, json.loads(args.snow.read_text()), archive)
    rows = ensemble_adjust.add_games(rows, json.loads(args.calendar.read_text()), PERIODS["main"][0])
    if args.base:
        base = pd.read_csv(args.base, dtype={"location_id": "string"}, parse_dates=["target_date_jst"])
        base = base.rename(columns={"target_date_jst": "date", "hour_jst": "hour"})
        rows = rows.merge(base[KEYS + ["base", "actual"]], on=KEYS, how="left", validate="1:1",
                          suffixes=("", "_base"))
        paired = common(rows.loc[rows.date.between(*PERIODS["main"])], MODELS)
        if not (paired.actual == paired.actual_base).all() or not np.isfinite(paired.base).all():
            raise ValueError("Base archive does not match the common cohort")
        files["base"] = args.base
    names = MODELS + [f"{family}_{w}" for family in ("tree", "weather") for w in WEIGHTS]
    selection = select(rows, names)
    table = evaluate(rows, names)
    check_mini(table, original)
    args.output.mkdir(parents=True, exist_ok=True)
    scores = args.output / "scores.csv"
    table.to_csv(scores, index=False)
    files.update(calendar=args.calendar, provenance=provenance)
    files.update(small=args.small, small_run=meta, mini_run=receipt, snow=args.snow, archive=args.archive)
    modules = [rain_blend, rain_model, snow_adjust, snow_live, ensemble_adjust, event_adjust, event_schedule]
    sources = [Path(__file__), *(Path(m.__file__) for m in modules)]
    ledger = {
        "run_id": args.output.name, "mode": original["forecast_mode"], "periods": PERIODS,
        "weights_pct": WEIGHTS, "selection": selection, "small": model, "mini": chronos.REVISION,
        "base_archive": "82143e8cca0640097599f53020829e66423e1f20" if args.base else None,
        "features": "toyama-rain-lightgbm-v1", "rounds": rain_model.ROUNDS,
        "seed": rain_model.PARAMS["seed"], "label_delay_days": rain_model.LABEL_DELAY,
        "input_sha256": {key: sha256(path) for key, path in files.items()},
        "code_sha256": {p.name: sha256(p) for p in sources},
        "output_sha256": {scores.name: sha256(scores)},
    }
    (args.output / "run.json").write_text(json.dumps(ledger, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("study", "small", "snow", "archive", "calendar", "output", "base"):
        parser.add_argument("--" + name, type=Path, required=name != "base")
    main(parser.parse_args())
