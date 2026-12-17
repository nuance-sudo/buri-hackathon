"""Pinned CPU Chronos-3 models for daily forecasting and historical comparison. No network or ML imports in Stage 1."""
from datetime import timedelta
import hashlib
from importlib.metadata import version
import math
import os
from pathlib import Path

REVISION = "5cb6b99d5bc3d8c2817dd54045e683835aba4746"
FILES = {
    "config.json": "3cef5aa4c2a8621292c12b2918b43a817a303efca30af38859726c4245a7b014",
    "model.safetensors": "dc42c2b3f18cfac3838af76fc325a54a88ddf44b170268a80f719b133504ca4c",
}
SMALL_REVISION = "807c03969daac1d7048aa2af2b7dadcee11d4747"
SMALL_FILES = {
    "config.json": "a250272645e33769f07cd73f9c4abd369c95abad4f6dc07f1481bf0f6ea8dd5b",
    "model.safetensors": "db823149c223b1c164acac77a93ad1878589a5ba95d89d74ca56c6f2e97dd6d4",
}
CONTEXT_DAYS = 28


def forecast(history, target_day, locations, predict_medians):
    """Keep gaps on the hourly axis. The last available day is usually D-2."""
    end = history.available_through
    if end >= target_day:
        raise ValueError("History must end before target_day")
    horizon = 24 * (target_day - end).days
    start = max(history.first_day, end - timedelta(days=CONTEXT_DAYS - 1))
    days = [start + timedelta(days=i) for i in range((end - start).days + 1)]
    result = {(loc, hour): None for loc in locations for hour in range(24)}
    contexts = {}
    for loc in locations:
        counts = [history.count(loc, day, h) for day in days for h in range(24)]
        if any(c is not None for c in counts):
            contexts[loc] = [math.nan if c is None else c for c in counts]
    if contexts:
        predictions = predict_medians(list(contexts.values()), horizon)
        for loc, series in zip(contexts, predictions, strict=True):
            if len(series) != horizon:
                raise ValueError("Unexpected Chronos forecast length")
            for h, value in enumerate(series[-24:]):
                if math.isfinite(value):
                    result[loc, h] = max(0.0, value)
    return result


def load_pipeline(revision: str):
    """Verify the pinned local files before loading a CPU model."""
    if revision == SMALL_REVISION:
        model_id, files = "amazon/chronos-3-small", SMALL_FILES
    elif revision == REVISION:
        model_id, files = "amazon/chronos-3-mini", FILES
    else:
        raise ValueError("Unknown Chronos model revision")
    model_path = Path(os.environ.get("CHRONOS_MODEL_DIR", ".artifacts/chronos"))
    for name, expected in files.items():
        with (model_path / name).open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest() != expected:
                raise ValueError(f"Chronos file does not match {revision}: {name}")

    import torch
    from chronos import Chronos3Pipeline

    torch.set_num_threads(1)
    torch.manual_seed(0)
    model = Chronos3Pipeline.from_pretrained(
        str(model_path), device_map="cpu", dtype=torch.float32, local_files_only=True,
    )
    metadata = {
        "model": model_id, "revision": revision, "sha256": files,
        "context_days": CONTEXT_DAYS, "seed": 0, "device": "cpu", "threads": 1,
        "quantile": 0.5, "dtype": "float32", "cross_learning": False,
        "context_upsampling": False, "snap_integers": False,
        "libraries": {name: version(name) for name in ("chronos-forecasting", "transformers", "torch")},
    }
    return model, metadata


def load_chronos_medians(revision: str):
    model, metadata = load_pipeline(revision)
    import torch

    median = model.quantiles.index(0.5)

    def predict_medians(contexts, horizon):
        with torch.inference_mode():
            outputs = model.predict(
                torch.tensor(contexts, dtype=torch.float32).unsqueeze(1),
                prediction_length=horizon, cross_learning=False, context_upsampling=False,
                snap_integers=False,
            )
            return [output[0, median].tolist() for output in outputs]

    return predict_medians, metadata


def make_chronos(revision: str):
    predict_medians, metadata = load_chronos_medians(revision)

    def predict(history, target_day, locations):
        return forecast(history, target_day, locations, predict_medians)

    predict.metadata = metadata
    return predict
