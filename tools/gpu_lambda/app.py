"""Run both models on a single Lambda GPU with fixed synthetic inputs."""

import os
import time
from functools import lru_cache
from pathlib import Path

DEVICE = "cuda:0"
HORIZON = 24
CONTEXT_HOURS = 7 * HORIZON
CONTEXTS = [
    [baseline + (10 if 8 <= hour % 24 < 18 else 0) for hour in range(CONTEXT_HOURS)]
    for baseline in (15, 40)
]
ANNOUNCEMENT = (
    "青波スポーツセンターの屋内競技場でバスケットボールの親善試合を開催します。"
    "観客はチケットに記載された座席で試合を観戦します。13時開場、14時開始です。"
)
QUESTIONS = {
    "setting": ("会場の環境は？ 記載がなければ unknown を選ぶ。", {
        "indoor": "屋内の建物・競技場",
        "outdoor": "屋根のない屋外",
        "covered": "屋根がある開放通路や半屋外の広場",
        "unknown": "不明",
    }),
    "format": ("来場者の参加形式は？ 記載がなければ unknown を選ぶ。", {
        "seated": "指定の席で観覧する",
        "walk_in": "自由に入退場して見て回る",
        "unknown": "不明",
    }),
}


@lru_cache(maxsize=1)
def _load_models():
    # Set this before importing libraries that read their Hub settings at import.
    os.environ["HF_HUB_OFFLINE"] = "1"

    import torch

    if not torch.cuda.is_available():
        raise RuntimeError("CUDA is required for the GPU smoke test")
    torch.cuda.set_device(DEVICE)
    if not torch.cuda.is_bf16_supported(including_emulation=False):
        raise RuntimeError("A GPU with native bfloat16 support is required")

    from chronos import Chronos3Pipeline
    from strands_decider.infer import load_engine
    from strands_decider.schema import ChoiceQuestion

    chronos_path = Path(os.environ.get("CHRONOS_MODEL_DIR", "/opt/models/chronos"))
    decider_path = Path(os.environ.get("DECIDER_MODEL_DIR", "/opt/models/decider"))
    for path in (chronos_path, decider_path):
        if not path.is_dir():
            raise FileNotFoundError(f"Missing local model directory: {path}")

    chronos = Chronos3Pipeline.from_pretrained(
        str(chronos_path), device_map=DEVICE, dtype=torch.bfloat16, local_files_only=True,
    )
    decider = load_engine(str(decider_path), device=DEVICE, use_prefix_cache=False)
    gpu_device = torch.device(DEVICE)
    if chronos.model.device != gpu_device or any(
        parameter.device != gpu_device for parameter in decider.model.parameters()
    ):
        raise RuntimeError("Both models must be loaded on the Lambda GPU")

    questions = {
        name: ChoiceQuestion(instructions=question, criteria=choices)
        for name, (question, choices) in QUESTIONS.items()
    }
    return torch, chronos, decider, questions


def _forecast(torch, chronos):
    started = time.perf_counter()
    x = torch.tensor(CONTEXTS, dtype=torch.float32).unsqueeze(1)
    with torch.inference_mode():
        outputs = chronos.predict(
            x, prediction_length=HORIZON, cross_learning=False,
            context_upsampling=False, snap_integers=False,
        )
    torch.cuda.synchronize()
    expected_shape = (1, len(chronos.quantiles), HORIZON)
    if len(outputs) != len(CONTEXTS) or any(
        output.shape != expected_shape for output in outputs
    ):
        raise RuntimeError("Chronos returned an unexpected forecast shape")
    if not all(torch.isfinite(output).all().item() for output in outputs):
        raise RuntimeError("Chronos returned a non-finite forecast")

    median = chronos.quantiles.index(0.5)
    return {
        "model": "amazon/chronos-3-base",
        "inference_seconds": round(time.perf_counter() - started, 3),
        "forecast_shape": [len(outputs), *expected_shape],
        "finite": True,
        "median_first_three": [output[0, median, :3].tolist() for output in outputs],
    }


def _classify(torch, decider, questions):
    started = time.perf_counter()
    with torch.inference_mode():
        answers = decider.ask(ANNOUNCEMENT, questions).answers
    torch.cuda.synchronize()
    if answers.keys() != QUESTIONS.keys():
        raise RuntimeError("Strands Decider returned unexpected questions")
    classifications = {}
    for name, answer in answers.items():
        choice, confidence = answer.choice, float(answer.confidence)
        if choice not in QUESTIONS[name][1] or not 0 <= confidence <= 1:
            raise RuntimeError("Strands Decider returned an invalid classification")
        classifications[name] = {"choice": choice, "confidence": confidence}

    return {
        "model": "StrandsAgents/strands-decider-2B-qwen3.5-v1-2610",
        "inference_seconds": round(time.perf_counter() - started, 3),
        "classifications": classifications,
    }


def handler(event, context):
    if event != {"action": "smoke"}:
        raise ValueError('Expected exactly {"action": "smoke"}')

    started = time.perf_counter()
    torch, chronos, decider, questions = _load_models()
    torch.cuda.synchronize()
    model_load_seconds = round(time.perf_counter() - started, 3)
    forecast = _forecast(torch, chronos)
    classification = _classify(torch, decider, questions)

    return {
        "gpu": torch.cuda.get_device_name(),
        "model_load_seconds": model_load_seconds,
        "total_seconds": round(time.perf_counter() - started, 3),
        "memory_mib": {
            "peak_allocated": round(torch.cuda.max_memory_allocated() / 2**20, 2),
            "peak_reserved": round(torch.cuda.max_memory_reserved() / 2**20, 2),
            "total": round(torch.cuda.get_device_properties(DEVICE).total_memory / 2**20, 2),
        },
        "chronos": forecast,
        "decider": classification,
    }
