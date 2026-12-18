"""Compare site-specific event prompts with an immutable day-ahead forecast locally."""

import argparse
import hashlib
import json
import math
import os
import subprocess
from datetime import date, datetime
from pathlib import Path

from .backtest import issue_time
from .chronos import SMALL_REVISION, load_pipeline
from .event_schedule import select, slots

QWEN_REVISION = "97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3"
QWEN_FILES = {
    "config.json": "b5bf1f51fc45be473a54718cef92448d90a1be001bf9b9a44b8c7f10a19feaa9",
    "model.safetensors": "0437e45c94563b09e13cb7a64478fc406947a93cb34a7e05870fc8dcd48e23fd",
    "tokenizer.json": "def76fb086971c7867b829c23a26261e38d9d74e02139253b38aeb9df8b4b50a",
    "tokenizer_config.json": "253153d0738ceb4c668d2eff957714dd2bea0b56de772a9fdccd96cbf517e6a0",
}


def predict(day, contexts, requests, encoder_dir):
    os.environ["HF_HUB_OFFLINE"] = "1"
    for name, expected in QWEN_FILES.items():
        with (encoder_dir / name).open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
                raise ValueError(f"Unexpected Qwen file: {name}")
    import pandas as pd
    import torch
    from chronos.chronos3.text import Chronos3TextEncoder, ForecastTexts, ItemTranslation, Statement

    model, _ = load_pipeline(SMALL_REVISION)
    model.text_encoder = Chronos3TextEncoder(model.model.text_config, device="cpu",
                                             model_id=str(encoder_dir), dtype=torch.bfloat16)
    times = pd.date_range(end=pd.Timestamp(day) - pd.Timedelta(hours=25), periods=672, freq="h")
    frames, texts = [], {}
    for site, request in requests.items():
        frames.append(pd.DataFrame(dict(item_id=site, timestamp=times, target=contexts[site])))
        hours = request["hours"]
        statement = Statement(request["prompt"], "level_shift", episodes=((24 + min(hours), 24 + max(hours)),))
        texts[site] = ItemTranslation(times[-1], (statement,))
    batch = pd.concat(frames, ignore_index=True)

    def forecast(text):
        result = model.predict_df(batch, prediction_length=48, text=text, freq="h", cross_learning=False,
                                  symmetric_averaging=False, context_upsampling=False, snap_integers=False)
        values = result.set_index(["item_id", "timestamp"]).predictions
        return {site: [float(values[site, pd.Timestamp(day) + pd.Timedelta(hours=h)]) for h in range(24)]
                for site in requests}

    # Text conditioning disables symmetric averaging, unlike daily publication.
    return forecast(None), forecast(ForecastTexts("h", 48, 1, texts))


def compare(issue, calendar, infer):
    day = date.fromisoformat(issue["day"])
    if issue["revision"] != SMALL_REVISION or not isinstance(calendar, list):
        raise ValueError("Expected pinned Small publication and calendar array")
    cutoff = min(issue_time(day), datetime.fromisoformat(issue["cutoff"]))
    events = select(calendar, day, "strict", as_of=cutoff)
    requests, skipped = {}, {}
    for site, base in issue["base"].items():
        matches = [e for e in events if site in e["sites"]]
        if not matches:
            continue
        if site in issue["annual_sites"]:
            skipped[site] = "annual"
            continue
        if len(matches) != 1:
            skipped[site] = "multiple_events"
            continue
        event = matches[0]
        prompts = event.get("site_prompts")
        prompt = prompts.get(site) if isinstance(prompts, dict) else None
        try:
            prepared = datetime.fromisoformat(event.get("prepared_at"))
        except (TypeError, ValueError):
            prepared = None
        if (event.get("steering_reason") not in ("first", "no_comparable_history")
                or prepared is None or prepared.tzinfo is None or prepared > cutoff
                or prepared < datetime.fromisoformat(event["published_at"])
                or not isinstance(prompt, str) or not prompt.strip() or event["end"] is None):
            skipped[site] = "unknown"
            continue
        hours = [h for loc, h, phase in slots(event) if loc == site and phase == "during"]
        if not any(base[h] is not None for h in hours):
            skipped[site] = "missing"
            continue
        requests[site] = dict(event_id=event["id"], source=event["source"], prompt=prompt,
                              prepared_at=event["prepared_at"], reason=event["steering_reason"],
                              published_at=event["published_at"], fetched_at=event["fetched_at"], hours=hours)
    if requests:
        control, steered = infer(day, issue["contexts"], requests)
        for site, entry in requests.items():
            base = entry["base"] = issue["base"][site]
            for name, values in (("control", control[site]), ("comparison", steered[site])):
                if len(values) != 24 or not all(math.isfinite(x) for x in values):
                    raise ValueError("Invalid comparison forecast")
                entry[name] = [None if b is None else max(0, v) for b, v in zip(base, values, strict=True)]
    return dict(day=str(day), forecast_sha256=issue["forecast_sha256"], cutoff=cutoff.isoformat(),
                small=SMALL_REVISION, encoder=QWEN_REVISION, comparisons=requests, skipped=skipped)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ledger")
    parser.add_argument("day")
    parser.add_argument("calendar", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--encoder", type=Path, default=Path(".artifacts/qwen"))
    args = parser.parse_args()
    issue = json.loads(subprocess.check_output(
        ["node", "dist/passages/event-comparison-cli.js", args.ledger, args.day]))
    result = compare(issue, json.loads(args.calendar.read_text(encoding="utf-8")),
                     lambda *inputs: predict(*inputs, args.encoder))
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(result, stream, ensure_ascii=False, allow_nan=False, indent=2)


if __name__ == "__main__":
    main()
