"""Compare two versions of the 500-example training set on aligned rows."""
import json
import sys
from collections import Counter
from pathlib import Path

old, new = map(Path, sys.argv[1:3])
seeds = (17, 42, 73)


def read(path):
    return [json.loads(s) for s in path.read_text().splitlines()]


def scores(root, seed, examples, method):
    predictions = read(root / f"paired-{seed}.jsonl")
    result = {}
    for r, x in zip(examples, predictions, strict=True):
        assert (r["id"], r["input"], r["target"]) == (x["id"], x["input"], x["gold"])
        p, t = x[method], x["gold"]
        exact = p == t
        flags = {"exact": exact, "intent": p["intent"] == t["intent"],
                 "ops": p["operations"] == t["operations"]}
        if r["split"] == "probe":
            flags[r["family"]] = exact
        if t["ageMode"] == "range":
            flags["range"] = exact
        if "_2]" in r["input"]["masked"]:
            flags["multi"] = exact
        for field, ids in t["selected"].items():
            if f"[{field.upper()}_2]" in r["input"]["masked"]:
                flags[str(ids)] = p["selected"].get(field) == ids
        result[r["id"]] = flags
    return result


examples = []
for split in ("dev", "probe"):
    rows = read(old / f"{split}.jsonl")
    assert rows == read(new / f"{split}.jsonl")
    examples.extend(rows)

for method in ("B", "plus"):
    runs = [[scores(root, seed, examples, method) for seed in seeds] for root in [old, new]]
    for split in ("dev", "probe"):
        print(method, split)
        counts = Counter()
        for r in examples:
            if r["split"] != split:
                continue
            flags = [[run[r["id"]] for run in version] for version in runs]
            for metric in flags[0][0]:
                for i in range(3):
                    counts[metric,flags[0][i][metric],flags[1][i][metric]] += 1
            correct = [sum(item["exact"] for item in v) for v in flags]
            if correct[0] != correct[1]:
                print(r["id"], *correct, r["audit"]["raw"])
        for metric in sorted({key[0] for key in counts}):
            both, gain, loss, neither = [counts[metric,a,b] for a,b in
                                        [(True,True),(False,True),(True,False),(False,False)]]
            print(metric, both+loss, "->", both+gain, "/", both+gain+loss+neither,
                  "gain", gain, "loss", loss)
