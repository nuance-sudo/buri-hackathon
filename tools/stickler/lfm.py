"""Exact action selection on synthetic fixed histories, separate from v3 intent labels."""
from importlib.metadata import version
import json
from math import ceil
import sys

from score import same


def stats(rows):
    hits = [same(row["expected"], row["choice"]) for row in rows]
    targets = [row for row in rows if row["expected"] != "none"]
    abstain = [row for row in rows if row["expected"] == "none"]
    selected = [row for row in targets if row["included"]]
    elapsed = sorted(row["elapsedMs"] for row in rows)
    warm = sorted(row["elapsedMs"] for row in rows if row.get("loadMs") == 0)
    return {
        "correct": sum(hits), "total": len(rows),
        "requested": len(targets), "included": len(selected),
        "selectedCorrect": sum(same(row["expected"], row["choice"]) for row in selected),
        "abstainRequired": len(abstain), "abstainedCorrect": sum(row["choice"] == "none" for row in abstain),
        "incorrectSelections": sum(not hit and r["choice"] != "none" for r, hit in zip(rows, hits)),
        "misses": [i + 1 for i, hit in enumerate(hits) if not hit],
        "groups": {k: [sum(hit for hit, r in zip(hits, rows) if r["category"] == k),
                       sum(r["category"] == k for r in rows)] for k in sorted({r["category"] for r in rows})},
        "elapsedP50Ms": elapsed[ceil(len(rows) * .5) - 1], "elapsedP95Ms": elapsed[ceil(len(rows) * .95) - 1],
        "loadRequestMs": [r["elapsedMs"] for r in rows if r.get("loadMs")],
        "warmCount": len(warm), "warmP50Ms": warm[ceil(len(warm) * .5) - 1] if warm else None,
        "warmP95Ms": warm[ceil(len(warm) * .95) - 1] if warm else None,
        "maxSampledRssKiB": max((r["modelRssKiB"] + r["nodeRssKiB"] for r in rows
                                 if r.get("modelRssKiB") and r.get("nodeRssKiB")), default=None),
    }


if __name__ == "__main__":
    batch = json.load(sys.stdin)
    forward = batch["forward"]
    output = {"stickler": version("stickler-eval"), "model": forward[0]["quant"], "forward": stats(forward)}
    if "back" in batch:
        back = batch["back"]
        output["reverse"] = stats(back)
        output["changed"] = sum(not same(a["choice"], b["choice"]) for a, b in zip(forward, back, strict=True))
        output["bothCorrect"] = sum(same(a["choice"], a["expected"]) and same(a["choice"], b["choice"])
                                    for a, b in zip(forward, back, strict=True))
    print(json.dumps(output, indent=2))
