"""Score one frozen run, including the enabled shortlist in the browser."""

import csv
import json
import math
from pathlib import Path
import sys

sys.path.insert(0, "tools/stickler")
from score import same

FIELDS = ("card", "first", "second")
ORDERS = ("normal", "reverse")


def rate(flags):
    values = [x for x in flags if x is not None]
    return dict(
        n=len(values),
        hits=sum(values),
        pct=round(100 * sum(values) / len(values), 2) if values else None,
    )


def timing(times):
    if not times:
        return None
    ordered = sorted(times)
    return dict(
        n=len(times),
        first=times[0],
        max=max(times),
        **{
            f"p{p}": ordered[math.ceil(len(times) * p / 100) - 1]
            for p in (50, 90, 95, 99)
        },
        **{f"within{t}": rate(x <= t for x in times) for t in (200, 300, 500, 1000)},
    )


def score(g, ui=None, b=None):
    if ui is None and b is None:
        return None
    gold = [g[k] for k in FIELDS]
    if ui:
        # The generic buttons are visible top picks, but leave the field empty.
        top = [ui["cards"][0], *ui["top"]]
        sets = [ui["cards"], *ui["displayed"]]
        inferred = list(ui["selected"])
        for i in range(2):
            if i >= len(inferred):
                inferred.append(None)
            # Both AI buttons target the first open slot regardless of their source field.
            if not inferred[i] and ui["explicit"][i]:
                inferred[i] = ui["explicit"][i][0]
        while len(top) < 3:
            top.append(None)
        while len(sets) < 3:
            sets.append([])
        top = [x or "none" for x in top]
        for i in range(2):
            if not inferred[i]:
                sets[i + 1] = [*sets[i + 1], "none"]
        cond = ui["condition"]
        conditions = all(
            (
                same(cond.get(k), v)
                if k != "date" or not g["conditions"].get("issue")
                else v in cond.get("warning", "")
            )
            for k, v in g["conditions"].items()
        )
        conditions &= all(
            cond[k] == g["conditions"].get(k, False)
            for k in ("askAge", "askTime", "issue")
        )
    else:
        top = [b[k] for k in FIELDS]
        sets = [[v] for v in top]
        inferred = top[1:]
        conditions = None
    accepted = [v in allowed for v, allowed in zip(top, gold)]
    hits = [bool(set(values) & set(allowed)) for values, allowed in zip(sets, gold)]
    pair = g["card"] == ["compare"] and "none" not in gold[1] + gold[2]
    missing = [
        i
        for i in range(2)
        if gold[i + 1] == ["none"]
        and ("compare" in gold[0] or (i == 0 and gold[0][0] in ("single", "peak")))
    ]
    extra = any(
        v not in allowed and v != "none"
        for values, allowed in zip(sets, gold)
        for v in values
    )
    return dict(
        top=top,
        candidates=sets,
        **dict(zip(FIELDS, accepted)),
        exact=same(top, [a[0] for a in gold]),
        accepted=all(accepted),
        covered=all(hits),
        fieldHits=hits,
        pair=(
            (all(accepted[1:]) or top[1] in gold[2] and top[2] in gold[1])
            if pair
            else None
        ),
        invented=(
            any(inferred[i] not in (None, "none") for i in missing) if missing else None
        ),
        extra=extra,
        conditions=conditions,
        manual=ui["manual"] if ui else None,
        usable=(all(hits) and conditions and not cond["issue"]) if ui else None,
        system=(all(hits) and conditions) if ui else None,
    )


def summarize(rows):
    if not rows:
        return None
    result = {
        k: rate(r[k] for _, r in rows)
        for k in (
            *FIELDS,
            "exact",
            "accepted",
            "covered",
            "pair",
            "invented",
            "extra",
            "conditions",
            "system",
            "manual",
            "usable",
        )
    }
    result["display"] = {
        k: rate(r["fieldHits"][i] for _, r in rows) for i, k in enumerate(FIELDS)
    }
    result["none"] = {}
    for i, k in enumerate(FIELDS):
        pairs = [(g[k] == ["none"], r["top"][i] == "none") for g, r in rows]
        result["none"][k] = dict(
            precision=rate(a for a, b in pairs if b),
            recall=rate(b for a, b in pairs if a),
        )
    return result


def main(out):
    def lines(path):
        return [json.loads(s) for s in path.read_text().splitlines()]

    cases = lines(Path(__file__).with_name("cases.jsonl"))
    panels = lines(out / "panel.jsonl")
    calls = lines(out / "calls.jsonl")
    manifest = json.loads((out / "manifest.json").read_text())
    assert len(cases) == len(panels) == 100 and len(calls) == 200
    rows = []
    for g, p in zip(cases, panels):
        assert g["id"] == p["id"]
        row = dict(**g, A=score(g, p["A"]))
        for order in ORDERS:
            pred = p[order]["B"]
            row["B_" + order] = score(g, b=pred)
            row["C_" + order] = score(g, p[order]["C"], pred) if pred else None
        rows.append(row)
    arms = ["A", "B_normal", "C_normal", "B_reverse", "C_reverse"]

    def summary(sub):
        return {k: summarize([(r, r[k]) for r in sub if r[k]]) for k in arms}

    report = dict(
        overall=summary(rows),
        groups={
            k: summary([r for r in rows if r["group"] == k])
            for k in sorted({r["group"] for r in rows})
        },
    )
    report["policies"] = {
        k: summary([r for r in rows if r["policy"] == k])
        for k in sorted({r["policy"] for r in rows})
    }
    report["change"] = {}
    for arm in ("B", "C"):
        paired = [
            (r[arm + "_normal"], r[arm + "_reverse"])
            for r in rows
            if r[arm + "_normal"] and r[arm + "_reverse"]
        ]
        report["change"][arm] = {
            k: rate(a[k] != b[k] for a, b in paired)
            for k in ("top", "candidates", "covered")
        }
    report["impact"] = {}
    for order in ORDERS:
        paired = [(r["A"], r["C_" + order]) for r in rows if r["C_" + order]]
        report["impact"][order] = {
            k: dict(
                rescue=rate(b[k] for a, b in paired if not a[k]),
                regression=rate(not b[k] for a, b in paired if a[k]),
            )
            for k in ("accepted", "covered", "system")
        }
    attempted = [c for c in calls if c["attempted"]]
    report["api"] = dict(
        timing=timing([c["ms"] for c in attempted if c["status"] == "ok"]),
        timeout=rate(c.get("error") == "timeout" for c in attempted),
        error=rate(
            c["status"] == "error" and c["error"] != "timeout" for c in attempted
        ),
        usage=[c["usage"] for c in attempted if c.get("usage")] or None,
    )
    report["browserMs"] = {
        "A": timing([p["A"]["renderMs"] for p in panels]),
        **{
            order: timing([p[order]["C"]["renderMs"] for p in panels if p[order]["C"]])
            for order in ORDERS
        },
    }
    report["cost"] = {k: manifest[k] for k in ("calls", "questions", "reservedJPY")}
    report["cost"].update(
        actualJPY=None if attempted else 0,
        **{
            f"ceilingJPY{n}": (
                manifest["perCallJPY"] * n if "perCallJPY" in manifest else None
            )
            for n in (100, 1000)
        },
    )
    (out / "summary.json").write_text(json.dumps(report, indent=2) + "\n")
    (out / "results.jsonl").write_text(
        "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)
    )
    with (out / "comparison.csv").open("w", encoding="utf-8-sig") as stream:
        writer = csv.writer(stream)
        fields = ("top", "exact", "accepted", "covered", "system", "invented", "extra")
        writer.writerow(
            ["id", "group", "text", *(a + "_" + k for a in arms for k in fields)]
        )
        for r in rows:
            writer.writerow(
                [
                    r["id"],
                    r["group"],
                    r["text"],
                    *((r[a] or {}).get(k) for a in arms for k in fields),
                ]
            )


if __name__ == "__main__":
    main(Path(sys.argv[1]))
