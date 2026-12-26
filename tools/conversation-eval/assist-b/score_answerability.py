"""Score C reachability separately from the ninth answer. No offline model score."""
import hashlib
import json
import math
import sys
from collections import Counter
from importlib.metadata import version
from pathlib import Path

sys.path.insert(0, "tools/stickler")
from score import same, score

root = Path(sys.argv[1])
meta = json.loads((root / "manifest.json").read_text())
assert meta["complete"] and meta["mode"] in ("offline", "live")
raw = Path(__file__).with_name("answerability.jsonl").read_bytes()
assert hashlib.sha256(raw).hexdigest() == meta["dataset"]
cases = [json.loads(line) for line in raw.splitlines()]
details = json.loads((root / "observations.json").read_text())
assert same([d["id"] for d in details], [c["id"] for c in cases])
for row, case in zip(details, cases):
    row["expected"] = case["expected"]
routes = ["direct", "clarify", "reasoning", "unsupported"]
reached = [d for d in details if d["path"] == "decisions"]
summary = {k:meta[k] for k in ("mode","model","dataset","requestSHA","browser","calls","questionsPerCall")}
summary["stickler"] = version("stickler-eval")
assert summary["stickler"] == "1.1.0"
summary["gate"] = {k:Counter(r["path"] for r in details if r["expected"] == k) for k in routes}
summary["reached"] = len(reached)
summary["unexpectedLocalMap"] = [r["id"] for r in details if r["map"] and r["expected"] != "direct"]
summary["reasoningMissed"] = [r["id"] for r in details if r["path"] != "decisions" and r["expected"] == "reasoning"]
summary["modelScores"] = None

if meta["mode"] == "live":
    results = [json.loads(line) for line in (root / "calls.jsonl").read_text().splitlines()]
    assert meta["calls"] == len(details) and same([r["id"] for r in results],[c["id"] for c in cases])
    for row, result in zip(details, results):
        assert result["route"] in routes
        row.update(route=result["route"], action=result["action"], readiness=result["layout"]["readiness"])
    def evaluate(rows):
        gold = [dict(id=d["id"], intent=d["expected"], category=d["expected"]) for d in rows]
        predicted = {d["id"]:dict(first=d["route"]) for d in rows}
        scored = score(gold, predicted, [])
        return {k:scored[k] for k in ("total","initial","confusion","errors")}
    summary["modelScores"] = {"all24":evaluate(details), "reachedByC":evaluate(reached) if reached else None}
    summary["llmCandidatesInC"] = [d["id"] for d in reached if d["action"]=="considerLLM"]
    summary["missedReasoningInC"] = [d["id"] for d in details if d["expected"]=="reasoning"
                                      and d["id"] not in summary["llmCandidatesInC"]]
    elapsed = sorted(r["ms"] for r in results)
    summary["withSecretMs"] = {f"p{p}":elapsed[math.ceil(len(elapsed)*p/100)-1] for p in [50,95]}
else:
    assert meta["calls"] == 0

(root/"share.json").write_text(json.dumps(dict(summary=summary,details=details),ensure_ascii=False,indent=2)+"\n")
print(json.dumps(summary,ensure_ascii=False))
