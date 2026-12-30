import json
import math
import sys
from pathlib import Path
from stickler.comparators.exact import ExactComparator

root = Path(sys.argv[1])
meta = json.loads((root / "manifest.json").read_text())
rows = [json.loads(line) for line in (root / "rows.jsonl").read_text().splitlines()]
assert meta["complete"] and len(rows) == meta["cases"]
eq = ExactComparator()

def latency(times):
    return {key: round(sorted(times)[math.ceil(len(times)*p)-1], 2)
            for key, p in [("p50", .5), ("p95", .95)]} if times else {}

def hits(group, field, k):
    return sum(any(eq.compare(str(i), str(j)) == 1 for i in row[field][:k]
                   for j in row["want"]) for row in group)

live = meta["mode"] == "live"
scores = {"mode": meta["mode"], "split": meta["split"], "n": len(rows)}
if live:
    labelled = [r for r in rows if "operation" in r]
    scores.update(operation_correct=sum(eq.compare(r["operation"], r["route"]["operation"]) == 1 for r in labelled),
                  labelled=len(labelled), decision_ms=latency([r["decisionMs"] for r in rows]),
                  total_ms=latency([r["totalMs"] for r in rows]),
                  clarify=sum("clarify" in r["tools"] for r in rows))
if meta["split"] == "events":
    positive = [r for r in rows if r["want"]]
    negative = [r for r in rows if not r["want"]]
    lookup = [r["totalMs"]-r["decisionMs"] for r in rows if "search_knowledge" in r["tools"]]
    scores.update(positive=len(positive), negative=len(negative), top1=hits(positive,"ids",1),
                  top3=hits(positive,"ids",3), negative_with_hit=sum(bool(r["ids"]) for r in negative),
                  lookups=len(lookup), first_ms=round(lookup[0],2) if lookup else None, warm_ms=latency(lookup[1:]))
    if live:
        scores["typed_top3"] = hits(positive, "visible", 3)
(root / "score.json").write_text(json.dumps(scores, indent=2))
print(scores)
