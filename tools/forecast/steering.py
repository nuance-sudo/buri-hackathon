"""Offline replay of the four annual events. No changes to issued forecasts."""

import argparse
import csv
import hashlib
import json
import math
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

from .chronos import SMALL_FILES

# Hypotheses in JST, inclusive. These are not verified opening hours.
EVENTS = {
    "sanno": ("A shrine festival draws visitors to downtown streets.", 15, 21),
    "owara": ("An evening dance festival draws travelers through the city.", 16, 22),
    "fireworks": ("An evening fireworks display draws crowds.", 17, 23),
    "marathon": ("A road marathon draws runners and spectators.", 7, 14),
}


def statement(mode, event, offsets, span):
    """Return prose and inclusive steps from midnight of D-1. No target actuals."""
    description, start, end = EVENTS[event]
    if mode == "event":
        prose = description + " A temporary upward level shift occurs."
    elif mode in ("history", "both"):
        # Strongest four-hour average of last year's half-difference.
        windows = [(sum(offsets[h] for h in range(i, i + 4)) / 4, i)
                   for i in range(17 if event == "fireworks" else 5, 21)
                   if all(offsets.get(h) is not None for h in range(i, i + 4))]
        if not windows or span <= 0:
            return None
        delta, start = max(windows, key=lambda x: abs(x[0]))
        end = start + 3
        size = round(abs(delta) / span, 1)
        if not size:
            return None
        direction = "upward" if delta > 0 else "downward"
        prose = (f"Based on last year's event, a temporary {direction} level shift "
                 f"of about {size:.1f} of the context range is expected.")
        if mode == "both":
            prose = description + " " + prose
    else:
        raise ValueError(mode)
    return prose, (24 + start, 24 + end)


def inputs(facts, scores):
    groups = defaultdict(dict)
    with scores.open(encoding="utf-8-sig") as stream:
        for row in csv.DictReader(stream):
            day = date.fromisoformat(row["date"])
            key = day, row["series_id"], row["location_id"]
            h = int(row["hour"])
            if h in groups[key] or not 5 <= h <= 23:
                raise ValueError((key, h))
            groups[key][h] = (float(row["observed"]), float(row["adjustment"]) if row["adjustment"] else None)
    import numpy as np

    with np.load(facts) as archive:
        dates = [date.fromisoformat(d) for d in archive["dates"]]
        flow = archive["flow"]
    if flow.shape != (len(dates), 27, 24) or len(set(dates)) != len(dates):
        raise ValueError("Expected unique dates and 27 x 24 counts per day")
    index = dict(zip(dates, flow, strict=True))
    for (day, event, site), rows in sorted(groups.items()):
        if not 1 <= int(site) <= 27:
            raise ValueError(site)
        camera = int(site) - 1
        context = []
        for d in range(29, 1, -1):
            values = index[day - timedelta(days=d)][camera]
            if max(values) <= 0:
                context.extend([None] * 24)
            else:
                context.extend(int(v) if v >= 0 else None for v in values)
        valid = [x for x in context if x is not None]
        if not valid or any(index[day][camera, h] != y for h, (y, _) in rows.items()):
            raise ValueError(f"Missing context or inconsistent outcomes: {day} {site}")
        offsets = {h: a for h, (_, a) in rows.items()}
        prompts = {m: statement(m, event, offsets, max(valid) - min(valid))
                   for m in ("event", "history", "both")}
        yield day, event, site, context, prompts, rows


def run(args):
    cases = list(inputs(args.facts, args.scores))
    print(len(cases), "site-days", flush=True)
    import pandas as pd
    import torch
    from chronos import Chronos3Pipeline
    from chronos.chronos3.text import Chronos3TextEncoder, ForecastTexts, ItemTranslation, Statement
    from .steering_metrics import summarize

    class CachedEncoder(Chronos3TextEncoder):
        # chronos-forecasting 3.0.0 deduplicates strings only within a batch.
        def _embed(self, texts):
            missing = [t for t in texts if t not in cache]
            if missing:
                cache.update(zip(missing, super()._embed(missing), strict=True))
            return [cache[t] for t in texts]

    cache = {}
    torch.set_num_threads(2)
    torch.manual_seed(0)
    for name, digest in SMALL_FILES.items():
        with (args.small / name).open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                raise ValueError(name)
    # Pre-embed each distinct sentence once and release Qwen before loading Small.
    from chronos.chronos3.config import Chronos3TextConfig
    config = Chronos3TextConfig(**json.loads((args.small / "config.json").read_text())["text_config"])
    encoder = CachedEncoder(config, device="cpu", model_id=str(args.qwen), dtype=torch.bfloat16)
    keys = sorted({("This is variate <variate_0>. " + prompt[0], "series")
                   for case in cases for prompt in case[4].values() if prompt})
    keys.append(("This is <marker_0> of <variate_0>.", "marker"))
    args.output.mkdir(parents=True, exist_ok=True)
    cache_file = args.output / "embeddings.pt"
    if args.resume and cache_file.exists():
        cache.update(torch.load(cache_file, weights_only=True))
    for start in range(0, len(keys), 6):
        print("Encoding", start, "/", len(keys), flush=True)
        chunk = keys[start:start + 6]
        if any(k not in cache for k in chunk):
            encoder._embed(chunk)
            torch.save(cache, cache_file.with_suffix(".tmp"))
            cache_file.with_suffix(".tmp").replace(cache_file)
    encoder.unload()
    if args.encode_only:
        return
    model = Chronos3Pipeline.from_pretrained(str(args.small), device_map="cpu",
                                            dtype=torch.float32, local_files_only=True)
    model.text_encoder = encoder
    run_id = hashlib.sha256(repr(cases).encode() + Path(__file__).read_bytes()).hexdigest()[:16]
    predictions = {}
    audit = {}
    for mode in ("base", "event", "history", "both"):
        frames, items = [], {}
        for i, (day, event, site, context, prompts, _) in enumerate(cases):
            item = f"{day}/{site}"
            times = pd.date_range(end=pd.Timestamp(day) - pd.Timedelta(hours=25), periods=672, freq="h")
            if mode != "base":
                if not prompts[mode]:
                    predictions[i, mode] = predictions[i, "base"]
                    continue
                sentence, steps = prompts[mode]
                st = Statement(sentence, "level_shift", episodes=(steps,))
                items[item] = ItemTranslation(times[-1], (st,))
                audit.setdefault(item, {})[mode] = prompts[mode]
            frames.append(pd.DataFrame(dict(item_id=item, timestamp=times, target=context)))
        if not frames:
            continue
        print(mode, len(frames), flush=True)
        parts = []
        for start in range(0, len(frames), 64):
            checkpoint = args.output / f"{run_id}-{mode}-{start}.csv"
            if args.resume and checkpoint.exists():
                part = pd.read_csv(checkpoint, parse_dates=["timestamp"], float_precision="round_trip")
            else:
                batch = pd.concat(frames[start:start + 64], ignore_index=True)
                selected = {k: items[k] for k in batch.item_id.unique()} if items else {}
                text = ForecastTexts("h", 48, 1, selected) if selected else None
                part = model.predict_df(batch, prediction_length=48, text=text, freq="h", batch_size=16,
                                        cross_learning=False, symmetric_averaging=False,
                                        context_upsampling=False, snap_integers=False)
                part = part[["item_id", "timestamp", "predictions"]]
                part.to_csv(checkpoint.with_suffix(".tmp"), index=False)
                checkpoint.with_suffix(".tmp").replace(checkpoint)
            parts.append(part)
            print(mode, start, flush=True)
        df = pd.concat(parts, ignore_index=True)
        values = df.set_index(["item_id", "timestamp"]).predictions
        for i, (day, event, site, _, _, _) in enumerate(cases):
            if (i, mode) not in predictions:
                predictions[i, mode] = [float(values[f"{day}/{site}", pd.Timestamp(day) + pd.Timedelta(hours=h)])
                                        for h in range(24)]
    rows = []
    for i, (day, event, site, _, _, outcomes) in enumerate(cases):
        for h, (actual, offset) in outcomes.items():
            preds = {m: predictions[i, m][h] for m in ("base", "event", "history", "both")}
            if not all(math.isfinite(v) for v in preds.values()):
                raise ValueError("Nonfinite forecast")
            preds = {m: max(0, v) for m, v in preds.items()}
            if event == "fireworks" and h < 17:
                preds = dict.fromkeys(preds, preds["base"])
            rows.append(dict(date=str(day), series_id=event, location_id=site, hour=h, observed=actual,
                             rule=max(0, preds["base"] + (offset or 0)), **preds))
    summary = summarize(rows)
    for name, data in [("summary", summary), ("prompts", audit)]:
        (args.output / f"{name}.json").write_text(json.dumps(data, indent=2, allow_nan=False))
    with (args.output / "predictions.csv").open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    print(summary["all"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("facts", "scores", "small", "qwen", "output"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--encode-only", action="store_true")
    run(parser.parse_args())
