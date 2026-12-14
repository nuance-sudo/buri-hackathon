"""Predict the remaining hours or the next two days with the pinned CPU Chronos-3 Small model."""

import argparse
import json
import math
import sys

from .chronos import SMALL_REVISION, load_chronos_medians


def parse_request(payload):
    if not isinstance(payload, dict) or payload.keys() != {"contexts", "horizon"}:
        raise ValueError("Expected a JSON object with contexts and horizon")
    horizon = payload["horizon"]
    if type(horizon) is not int or not (1 <= horizon <= 24 or horizon == 48):
        raise ValueError("horizon must be an integer from 1 to 24, or 48")
    contexts = payload["contexts"]
    if not isinstance(contexts, dict) or not contexts:
        raise ValueError("contexts must contain at least one location")

    lengths = set()
    for location, series in contexts.items():
        if not location or not isinstance(series, list) or not series:
            raise ValueError("Each location must have a non-empty hourly context")
        lengths.add(len(series))
        for count in series:
            if count is None:
                continue
            if type(count) not in (int, float) or not math.isfinite(count) or count < 0:
                raise ValueError(f"Invalid count in context for {location}")
    if len(lengths) != 1:
        raise ValueError("All contexts must have the same length")
    return contexts, horizon


def predict_contexts(contexts, horizon, predict_medians):
    predictions = {location: [None] * horizon for location in contexts}
    available = {
        location: [math.nan if count is None else count for count in series]
        for location, series in contexts.items()
        if any(count is not None for count in series)
    }
    if not available:
        return predictions
    result = predict_medians(list(available.values()), horizon)
    if len(result) != len(available):
        raise ValueError("Unexpected number of Chronos forecasts")
    for location, series in zip(available, result, strict=True):
        if len(series) != horizon:
            raise ValueError(f"Unexpected Chronos forecast length for {location}")
        if any(type(value) not in (int, float) or not math.isfinite(value) for value in series):
            raise ValueError(f"Invalid Chronos forecast for {location}")
        predictions[location] = [max(0.0, value) for value in series]
    return predictions


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args(argv)
    try:
        contexts, horizon = parse_request(json.load(sys.stdin))
        predict_medians, metadata = load_chronos_medians(SMALL_REVISION)
        response = {
            "metadata": metadata,
            "predictions": predict_contexts(contexts, horizon, predict_medians),
        }
        print(json.dumps(response, allow_nan=False))
    except (OSError, ValueError, OverflowError) as error:
        parser.exit(1, f"{error}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
