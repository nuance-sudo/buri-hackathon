"""Score first routing decisions with the same Stickler comparator as v3."""
from collections import Counter, defaultdict
from importlib.metadata import version
import json
from pathlib import Path
import sys

from score import same

out = Path(sys.argv[1])
meta = json.load(sys.stdin)
gold = meta.pop("gold")
predictions = defaultdict(dict)
for line in (out / "predictions.jsonl").read_text().splitlines():
    row = json.loads(line)
    pred = predictions[row["arm"]]
    if row["id"] in pred:
        raise ValueError("duplicate prediction")
    pred[row["id"]] = row["first"]

report = {}
for arm, pred in predictions.items():
    if list(pred) != [row["id"] for row in gold]:
        raise ValueError("missing or unexpected prediction")
    groups = defaultdict(Counter)
    errors = []
    for row in gold:
        first = pred[row["id"]]
        count = groups[row["group"]]
        count["total"] += 1
        count[first] += 1
        if not any(same(label, first) for label in row["allowed"]):
            errors.append({"id": row["id"], "first": first})
            count["errors"] += 1
    report[arm] = dict(groups=groups, errors=errors)

changes = []
if "baseline" in predictions:
    for key, before in predictions["baseline"].items():
        after = predictions["current"][key]
        if before != after:
            changes.append({"id": key, "before": before, "after": after})
result = dict(meta, mode="offline-routing", sticklerVersion=version("stickler-eval"), arms=report, changes=changes)
print(out / "stickler.json")
print(json.dumps(report, indent=2))
(out / "stickler.json").write_text(json.dumps(result, indent=2) + "\n")
# The challenge set is diagnostic. Calibration and v3 enforce their routing contract.
sys.exit(1 if meta["stage"] != "challenge" and report["current"]["errors"] else 0)
