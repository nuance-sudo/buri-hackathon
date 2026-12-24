"""Compare dev gates and, only for complete runs, Decisions choices."""
from pathlib import Path
import json
import sys

from score import same


def report(folder):
    trial = json.loads((folder / "dispatch.json").read_text())
    base = json.loads((folder / "score.json").read_text())["details"]
    rows = [json.loads(s) for s in (folder / "predictions.jsonl").read_text().splitlines()]
    expected, pred = trial["expected"], trial["predictions"]
    if expected.keys() != pred.keys():
        raise ValueError("Missing or extra prediction")
    dev = {i for i in expected if not i.startswith("probe-")}
    probes = set(expected) - dev
    old = {r["id"] for r in rows if r.get("risk")}
    new = {i for i in dev if pred[i]["delegated"]}
    failures = {t["id"] for d in base for t in d["turns"] if t["changed"]} & dev
    first = {d["first_failure"] for d in base} & dev
    wrong = {t["id"] for d in base for t in d["turns"] if t["wrong_map"]} & dev

    def coverage(ids):
        return dict(utterances=len(ids), failed=len(failures & ids), first=len(first & ids),
                    wrong_map=len(wrong & ids), passed=len(ids - failures))

    result = dict(dev=len(dev), probes=len(probes), baseline=coverage(dev),
                  existing=coverage(old), proposed=coverage(new), missed_first=sorted(first - new))
    if trial["mode"] == "live" and all(p["choice"] not in (None, "error") for p in pred.values()):
        for name, ids in (("dev_all", dev), ("dev_delegated", new), ("contrast", probes)):
            misses = sorted(i for i in ids if not same(pred[i]["choice"], expected[i]))
            result[name] = dict(correct=len(ids) - len(misses), total=len(ids), misses=misses)
    return result


if __name__ == "__main__":
    path = Path(sys.argv[1])
    output = json.dumps(report(path), indent=2)
    (path / "routing-score.json").write_text(output)
    print(output)
