"""Private GPU worker. The caller supplies counts and dated public notice excerpts only."""
import math
import time

from app import _load_models, QUESTIONS

SITES = [f"{i:02}" for i in range(1, 28)]


def validated(event):
    if (not isinstance(event, dict) or set(event) != {"contexts", "notices"}
            or not isinstance(event["contexts"], dict) or sorted(event["contexts"]) != SITES):
        raise ValueError("Unexpected GPU forecast request")
    notices = event["notices"]
    if (not isinstance(notices, dict) or not notices.keys() <= {"previous", "current"}
            or any(not isinstance(text, str) or not 0 < len(text.strip()) <= 800 for text in notices.values())):
        raise ValueError("Invalid announcement")
    histories = {}
    for site, series in event["contexts"].items():
        if not isinstance(series, list) or len(series) != 672 or any(
            x is not None and (type(x) not in (float, int) or not math.isfinite(x) or x < 0) for x in series
        ):
            raise ValueError("Invalid hourly history")
        if any(x is not None for x in series):
            histories[site] = [math.nan if x is None else x for x in series]
    if not histories:
        raise ValueError("No history")
    return histories, notices


def handler(event, context):
    histories, notices = validated(event)
    start = time.monotonic()
    torch, chronos, decider, questions = _load_models()
    predictions = {site: [None] * 24 for site in SITES}
    decisions = {}
    torch.manual_seed(0)
    with torch.inference_mode():
        for key, text in notices.items():
            answers = decider.ask(text, questions).answers
            if answers.keys() != QUESTIONS.keys():
                raise ValueError("Missing event classifications")
            decisions[key] = {}
            for question, answer in answers.items():
                if answer.choice not in QUESTIONS[question][1] or not 0 <= float(answer.confidence) <= 1:
                    raise ValueError("Invalid event classification")
                decisions[key][question] = answer.choice
        series = torch.tensor(list(histories.values()), dtype=torch.float32).unsqueeze(1)
        outputs = chronos.predict(series, prediction_length=48, cross_learning=False,
                                  context_upsampling=False, snap_integers=False)
        median = chronos.quantiles.index(0.5)
        for site, output in zip(histories, outputs, strict=True):
            if tuple(output.shape) != (1, len(chronos.quantiles), 48):
                raise ValueError("Unexpected Chronos output shape")
            counts = output[0, median, 24:].tolist()
            if not all(math.isfinite(x) for x in counts):
                raise ValueError("Invalid Chronos forecast")
            predictions[site] = [max(0., x) for x in counts]
    torch.cuda.synchronize()
    return {"predictions": predictions, "decisions": decisions, "seconds": round(time.monotonic() - start, 3),
            "gpu": torch.cuda.get_device_name(), "model": "amazon/chronos-3-base",
            "revision": "82143e8cca0640097599f53020829e66423e1f20",
            "decider_revision": "4d27d8d7edcfd6616806c8684e20e2673684e283"}
