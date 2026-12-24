"""Offline scoring of validated kanburi-ja-3 observations. No provider calls."""
import hashlib
import json
import sys
from collections import Counter, defaultdict
from importlib.metadata import version
from pathlib import Path

try:
    from stickler.comparators.exact import ExactComparator
    from stickler.structured_object_evaluator.models.confidence.metrics import (
        AUROCMetric, BrierScoreMetric, ConfidencePair, ECEMetric,
    )
except ImportError as exc:
    raise SystemExit("Install with python3 -m pip install -r tools/stickler/requirements.txt") from exc

EXACT = ExactComparator()


def same(left, right):
    # Preserve types and distinguish absent fields from explicit null.
    def encode(value):
        return json.dumps(value, sort_keys=True, allow_nan=False)
    return EXACT.compare(encode(left), encode(right)) == 1


def differences(expected, actual, prefix=""):
    for key in sorted(expected.keys() | actual.keys()):
        path = prefix + key
        if key not in expected or key not in actual:
            yield path
        elif isinstance(expected[key], dict) and isinstance(actual[key], dict):
            yield from differences(expected[key], actual[key], path + ".")
        elif not same(expected[key], actual[key]):
            yield path


def score(gold, predictions, thresholds):
    confusion = defaultdict(Counter)
    errors = []
    pairs = []
    fields = defaultdict(Counter)
    categories = defaultdict(Counter)
    initial = tasks = 0
    intent_only = "expected" not in gold[0]
    for row in gold:
        item = predictions[row["id"]]
        first = item.get("first")
        if first is not None and (not isinstance(first, str) or not first):
            raise ValueError("Invalid first label")
        hit = same(row["intent"], first)
        initial += hit
        confusion[row["intent"]][first or "(missing)"] += 1
        if first and item.get("confidence") is not None:
            pairs.append(ConfidencePair(is_match=hit, similarity=float(hit), confidence=item["confidence"]))
        category = categories[row["category"]]
        category["total"] += 1
        category["initial"] += hit
        if intent_only:
            if not hit:
                errors.append({"id": row["id"], "initialError": True})
            continue
        expected = row["expected"]
        answer = item.get("answer")
        changed = list(differences(expected, answer or {}))
        if not expected["clarify"] and not same(row["intent"], item.get("final")):
            changed.append("final")
        passed = not changed
        tasks += passed
        category["task"] += passed
        conditions = (answer or {}).get("conditions") or {}
        for name in expected["conditions"].keys() | conditions.keys():
            counts = fields[name]
            counts["total"] += 1
            counts["correct"] += ("conditions." + name not in changed and "conditions" not in changed)
        if not hit or changed:
            errors.append({"id": row["id"], "initialError": not hit, "changed": changed})

    cuts = []
    for threshold in thresholds:
        accepted = [p for p in pairs if p.confidence > threshold]
        wrong = sum(not p.is_match for p in accepted)
        cuts.append({"threshold": threshold, "accepted": len(accepted), "wrong": wrong,
                     "deferred": len(gold) - len(accepted),
                     "accuracy": 1 - wrong / len(accepted) if accepted else None})
    metrics = {m.name: m.compute(pairs)["value"] for m in (AUROCMetric(), BrierScoreMetric(), ECEMetric())}
    return {"total": len(gold), "initial": initial, "task": None if intent_only else tasks, "categories": categories,
            "conditions": fields, "confusion": confusion, "errors": errors,
            "confidence": {"count": len(pairs), **metrics, "cuts": cuts}}


def evaluate(meta, summary, records):
    imported = meta["mode"] == "import"
    if not imported and (summary["exhausted"] or any(meta[k] != summary[k] for k in ("hash", "stage", "mode"))):
        raise ValueError("Incomplete run or mismatched summary")
    gold = meta["gold"]
    ids = {row["id"] for row in gold}
    arms = {} if imported else summary["summaries"]
    groups = {arm: {} for arm in arms}
    for item in records:
        arm, key = item["arm"], item["id"]
        if imported:
            if not isinstance(arm, str) or not arm or "first" not in item:
                raise ValueError("Expected arm, id, first")
            groups.setdefault(arm, {})
        if arm not in groups or key not in ids or key in groups[arm]:
            raise ValueError("Unknown or duplicate arm/id")
        groups[arm][key] = item
    if not groups or any(group.keys() != ids for group in groups.values()):
        raise ValueError("Missing observations")
    thresholds = {meta["threshold"]}
    if meta["stage"] == "calibration":
        thresholds.update([.7, .8, .9, .95])
    results = {}
    for arm, group in groups.items():
        result = score(gold, group, sorted(thresholds))
        for key in (() if imported else ("initial", "task")):
            old = arms[arm][key]
            if (old["correct"], old["total"]) != (result[key], result["total"]):
                raise ValueError(f"{arm}: {key} differs from score.ts")
        results[arm] = result
    return results


def main(directory):
    meta = json.load(sys.stdin)
    if meta["mode"] == "import":
        raw = directory.read_bytes()
        meta["hash"] = hashlib.sha256(raw).hexdigest()
        results = evaluate(meta, None, map(json.loads, raw.splitlines()))
        path = directory.with_name(directory.name + ".stickler.json")
    else:
        summary = json.loads((directory / "summary.json").read_text())
        with (directory / "results.jsonl").open() as source:
            results = evaluate(meta, summary, map(json.loads, source))
        path = directory / "stickler.json"
    del meta["gold"]
    meta["sticklerVersion"] = version("stickler-eval")
    path.write_text(json.dumps({**meta, "arms": results}, indent=2, sort_keys=True, allow_nan=False) + "\n")
    for arm, result in results.items():
        print("Stickler", meta["mode"], meta["stage"], arm, "initial", result["initial"],
              "task", result["task"], "of", result["total"], "confidence", result["confidence"]["count"])
    print(path)


if __name__ == "__main__" and sys.argv[1:] != ["--check"]:
    main(Path(sys.argv[1]))
