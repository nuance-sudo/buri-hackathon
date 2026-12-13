"""Optional offline CPU smoke test for Strands Decider on synthetic Japanese events."""

import argparse
import json
import os
import time
from pathlib import Path

MODEL = "StrandsAgents/strands-decider-2B-qwen3.5-v1-2610"
REVISION = "4d27d8d7edcfd6616806c8684e20e2673684e283"
BASE = "Qwen/Qwen3.5-2B-Base"
BASE_REVISION = "b1485b2fa6dfa1287294f269f5fb618e03d52d7c"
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


def run_cases(cases, predict):
    results = []
    for case in cases:
        start = time.perf_counter()
        actual = predict(case["state"])
        duration = time.perf_counter() - start
        for labels in (actual, case["expected"]):
            if labels.keys() != QUESTIONS.keys() or any(
                labels[key] not in options for key, (_, options) in QUESTIONS.items()
            ):
                raise ValueError(f"Invalid labels for {case['id']}")
        results.append({
            "id": case["id"], "expected": case["expected"], "actual": actual,
            "correct": actual == case["expected"], "seconds": round(duration, 3),
        })
    return results


def decision_request(state):
    """Build one OpenAI Decisions request for inspection only. Never send it."""
    return {
        "model": "gpt-6-luna",
        "input": state,
        "questions": [
            {
                "type": "choice", "name": key, "instructions": text,
                "choices": [
                    {"value": value, "description": description}
                    for value, description in options.items()
                ],
            }
            for key, (text, options) in QUESTIONS.items()
        ],
    }


def checkpoints(download):
    from huggingface_hub import snapshot_download

    options = {"local_files_only": not download, "token": False, "max_workers": 2}
    path = snapshot_download(MODEL, revision=REVISION, allow_patterns=[
        "LICENSE.md", "provenance.json", "strands_decider_config.json",
        "head.safetensors", "lora/adapter_config.json", "lora/adapter_model.safetensors",
        "tokenizer*.json", "chat_template.jinja",
    ], **options)
    meta = json.loads((Path(path) / "provenance.json").read_text())
    if meta["base_model"] != BASE or meta["base_model_revision"] != BASE_REVISION:
        raise ValueError("Unexpected Strands Decider backbone")
    snapshot_download(BASE, revision=BASE_REVISION, allow_patterns=[
        "LICENSE", "config.json", "tokenizer*.json", "vocab.json", "merges.txt",
        "model.safetensors.index.json", "*.safetensors",
    ], **options)
    return path


def load_cpu(path):
    import torch
    from strands_decider import __version__
    from strands_decider.infer import EngineConfig, SystemOneEngine
    from strands_decider.modeling import StrandsDeciderModel
    from strands_decider.schema import ChoiceQuestion

    if __version__ != "0.4.0":
        raise RuntimeError("The low-memory CPU path requires strands-decider==0.4.0")

    class CpuEngine(SystemOneEngine):
        # 0.4.0 otherwise materializes a full fp32 copy on CPU (about 7 GiB).
        def _upcast_torso_for_cpu(self):
            pass

    with torch.inference_mode():
        model = StrandsDeciderModel.load(path)
        engine = CpuEngine(model, EngineConfig(device="cpu", use_prefix_cache=False))

    questions = {
        key: ChoiceQuestion(instructions=text, criteria=options)
        for key, (text, options) in QUESTIONS.items()
    }

    def predict(state):
        response = engine.ask(state, questions)
        return {key: answer.choice for key, answer in response.answers.items()}

    return predict


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--requests", action="store_true", help="Print request examples without sending")
    mode.add_argument("--download", action="store_true", help="Only populate the model cache")
    args = parser.parse_args()
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    if args.download:
        print(checkpoints(True))
        return
    cases = json.loads(Path(__file__).with_name("decider_cases.json").read_text(encoding="utf-8"))
    if args.requests:
        for case in cases:
            print(json.dumps(decision_request(case["state"]), ensure_ascii=False))
        return
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["HF_DEACTIVATE_ASYNC_LOAD"] = "1"
    start = time.perf_counter()
    predict = load_cpu(checkpoints(False))
    load_seconds = time.perf_counter() - start
    results = run_cases(cases, predict)
    print(json.dumps({
        "model": MODEL, "revision": REVISION, "base_revision": BASE_REVISION,
        "device": "cpu", "load_seconds": round(load_seconds, 3),
        "matched": sum(row["correct"] for row in results), "results": results,
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
