"""Compare frozen eight-field operation decisions, without calling a provider."""
import json
import sys
from pathlib import Path

from score import same

FIELDS = ("place", "date", "forecast", "time", "age", "metric", "baseline", "ratio")
OPS = {"KEEP", "SET", "CLEAR", "UNKNOWN"}


def index(rows):
    result = {}
    for row in rows:
        key = row["id"]
        if key in result:
            raise ValueError(f"duplicate id: {key}")
        result[key] = row
    return result


def read_run(folder, mode, arm):
    meta = json.loads((folder / "manifest.json").read_text())
    m = meta["manifest"]
    if (meta["mode"], m["version"], m["stage"]) != (mode, "kanburi-ja-3", "holdout"):
        raise ValueError("expected a v3 holdout run in " + mode)
    rows = map(json.loads, (folder / "results.jsonl").read_text().splitlines())
    result = index(row for row in rows if row["arm"] == arm)
    if list(result) != m["config"]["ids"] or len(result) != 100:
        raise ValueError("incomplete or reordered run")
    return result


def operations(row):
    ops = dict.fromkeys(FIELDS, "KEEP")
    seen = set()
    for choice in row["choices"]:
        field = choice["field"]
        if field not in ops or field in seen:
            raise ValueError("invalid operation field")
        seen.add(field)
        ops[field] = choice["op"]
    return ops


def bert(row):
    ops = row["prediction"]["operations"].copy()
    sex = ops.pop("sex")
    if sex not in OPS:
        raise ValueError("invalid sex operation")
    if sex != "KEEP":
        ops["age"] = sex if ops["age"] in (sex, "KEEP") else "UNKNOWN"
    return ops


def compare(run, study):
    rules = read_run(run, "offline", "A")
    direct = read_run(study / "holdout-fresh", "live", "B")
    saved = index(json.loads((study / "operations.json").read_text()))
    if rules.keys() != direct.keys() or rules.keys() != saved.keys():
        raise ValueError("different holdout IDs")
    results = {}
    for key, row in saved.items():
        outputs = {"rules": operations(rules[key]), "bert42": bert(row),
                   "decisions": operations({"choices": [
                       {"field": k[3:], "op": v["choice"]}
                       for k, v in direct[key]["firstFields"].items() if k.startswith("op_")]})}
        for ops in [row["gold"], *outputs.values()]:
            if set(ops) != set(FIELDS) or not set(ops.values()) <= OPS:
                raise ValueError("invalid operations for " + key)
        # Same rule-generated fields for every arm. A missing operation means KEEP.
        offered = [x["field"] for x in rules[key]["choices"]]
        for name, ops in outputs.items():
            counts = results.setdefault(name, {"exact": 0, "offered": 0, "correct": 0, "errors": {}})
            counts["exact"] += int(same(ops, row["gold"]))
            counts["offered"] += len(offered)
            counts["correct"] += sum(same(ops[f], row["gold"][f]) for f in offered)
            errors = [f for f in FIELDS if not same(ops[f], row["gold"][f])]
            if errors:
                counts["errors"][key] = errors
    return results


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("compare_operations.py OFFLINE_HOLDOUT_DIR STUDY_DIR")
    print(json.dumps(compare(Path(sys.argv[1]), Path(sys.argv[2])), indent=2))
