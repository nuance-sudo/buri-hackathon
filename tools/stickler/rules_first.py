import json
import sys
from pathlib import Path

from score import same, score

out, stage = Path(sys.argv[1]), sys.argv[2]
gold = json.load(sys.stdin)
records = json.loads((out / (stage + ".json")).read_text())["results"]
pred = {row["id"]: row for row in records}
assert len(pred) == len(records) == len(gold) == (24 if stage == "challenge" else 100)
result = score(gold, pred, [])
metrics = {name: [] for name in ("wrong_map", "extra_ask", "safe_ask", "required_ask",
                                 "delegated", "unnecessary_agent", "missed_agent")}
for row in gold:
    key = row["id"]
    actual, expected = pred[key]["answer"], row["expected"]
    changed = not same(actual["conditions"], row["base"])
    if changed and not same(actual["conditions"], expected["conditions"]):
        metrics["wrong_map"].append(key)
    if expected["clarify"]:
        metrics["required_ask"].append(key)
        if actual["clarify"] and not changed:
            metrics["safe_ask"].append(key)
    elif actual["clarify"]:
        metrics["extra_ask"].append(key)
    if pred[key]["delegated"]:
        metrics["delegated"].append(key)
        if row["category"] != "analysis":
            metrics["unnecessary_agent"].append(key)
    elif row["category"] == "analysis":
        metrics["missed_agent"].append(key)
result["diagnostics"] = metrics
(out / (stage + ".stickler.json")).write_text(json.dumps(result, indent=2, ensure_ascii=False))
print(stage, result["initial"], result["task"], {k: len(v) for k, v in metrics.items()})

if stage == "new01":
    correction = json.loads((out / "erratum.json").read_text())
    target, = (r for r in gold if r["id"] == correction["id"])
    target["expected"]["value"] = correction["value"]
    revised = score(gold, pred, [])
    revised["diagnostics"] = metrics  # Only the answer value changes.
    (out / "new01.revised.json").write_text(json.dumps(revised, indent=2, ensure_ascii=False))
    print("corrected", revised["initial"], revised["task"])

# Shadow routing uses only the first reading, before seeing the score.
failed = {r["id"] for r in (revised if stage == "new01" else result)["errors"] if r["changed"]}
flagged = {r["id"]: r["risk"] for r in records if r.get("risk")}
audit = {"flagged": flagged, "failed_flagged": sorted(failed.intersection(flagged)),
         "missed": sorted(failed.difference(flagged)), "correct_flagged": sorted(flagged.keys() - failed),
         "wrong_map_flagged": sorted(set(metrics["wrong_map"]).intersection(flagged)),
         "extra_ask_flagged": sorted(set(metrics["extra_ask"]).intersection(flagged))}
(out / (stage + ".routing.json")).write_text(json.dumps(audit, indent=2))
print("routing", {k: len(v) for k, v in audit.items()})
