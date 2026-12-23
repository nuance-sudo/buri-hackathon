"""Report paired differences on the same inputs, never counting seeds as new cases."""
import json
import sys
from collections import Counter
from pathlib import Path

root = Path(sys.argv[1])
runs = [[json.loads(s) for s in (root / f"paired-{seed}.jsonl").read_text().splitlines() if json.loads(s)["id"].startswith("dev-")]
        for seed in [17,42,73]]
counts = Counter()
for rows in zip(*runs, strict=True):
    r = rows[0]
    assert all(all(x[k] == r[k] for k in ("id","input","gold")) for x in rows)
    b,p = [sum(x[key] == x["gold"] for x in rows) for key in ("B","plus")]
    counts[b,p] += 1
    if b != 3 or p != 3:
        print(r["id"], b,p, r["input"]["masked"],r["input"]["context"])
print(counts)
for key in ["B","plus"]:
    def score(test):
        subset = [(x[key],x["gold"]) for run in runs for x in run if test(x)]
        return sum(a==b for a,b in subset),len(subset)
    print(key,"single",score(lambda x:"_2]" not in x["input"]["masked"]))
    print(key,"sex",score(lambda x: "性別" in x["input"]["masked"] or "[SEX_" in x["input"]["masked"]))
    print(key,"age range",score(lambda x:x["gold"]["ageMode"]=="range"))
for key in ("B","plus"):
    selections = Counter()
    for run in runs:
        for row in run:
            for field, ids in row["gold"]["selected"].items():
                if f"[{field.upper()}_2]" in row["input"]["masked"]:
                    predicted = row[key]["selected"].get(field, [])
                    selections[tuple(ids),tuple(predicted)] += 1
    print(key,"gold/predicted candidate IDs",selections)
