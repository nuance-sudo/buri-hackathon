"""Score the entire sequence, not just the last map. Only share whitelisted fields."""
from pathlib import Path
import json
import math
import sys
from importlib.metadata import version

sys.path.insert(0, "tools/stickler")
from score import same

root = Path(sys.argv[1])
manifest = json.loads((root / "manifest.json").read_text())
assert manifest["complete"] and version("stickler-eval") == "1.1.0"

def rows(f):
    return [json.loads(line) for line in f.read_text().splitlines()]

def timing(values):
    if not values:
        return None
    return {f"p{k}": sorted(values)[math.ceil(len(values)*k/100)-1] for k in [50,95]}

cases = {c["id"]: c for c in rows(Path(__file__).with_name("cases.jsonl"))}
obs = rows(root/"observations.jsonl")
assert len(obs) == manifest["cases"] + (3*manifest["modelCases"] if manifest["mode"] == "live" else 0)

def evaluate(row):
    c, t = cases[row["id"]], row["trace"]
    actual = t["maps"]
    expected = c["maps"]
    if c["id"] == "T003":
        for p in actual+expected:
            p["places"] = sorted(p.get("places", []))
    seen = set().union(*t["ui"])
    missing = sorted(set(c["need"])-seen)
    extras = sorted(seen-set(c["need"]+c["ok"]))
    wrong = not same(actual, expected[:len(actual)])
    checks = {
        "maps": same(actual, expected),
        "controls": not missing,
        "steps": not (t["drift"] or t.get("missing")) and same(t["calls"], c["requests"]),
        "open": t["open"] == (c["id"] != "B085"),
        "pending": c["action"] != "保留" or t.get("stage") == "draft",
    }
    errors = [k for k,v in checks.items() if not v]
    # Card accuracy only where the reviewed final card is explicit. Multi-step
    # changes are scored against the final decision, not intermediate drafts.
    cards = {"単一":"single", "比較":"compare", "順位":"rank", "ピーク":"peak"}
    required = [cards[v] for v in c["need"] if v in cards]
    direct = None
    if row["trial"] and len(required)==1:
        direct = same(row["replies"][-1]["card"],required[0])
    return dict(id=c["id"],trial=row["trial"],errors=errors,missing=missing,extra=extras,
                directCard=direct,decisions=row.get("replies",[]),updates=actual,
                wrongMap=wrong,passed=not errors)

def stats(records):
    return dict(n=len(records),passed=sum(r["passed"] for r in records),
                wrongMap=sum(r["wrongMap"] for r in records),
                missingUI=sum(bool(r["missing"]) for r in records),
                extraUI=sum(bool(r["extra"]) for r in records),
                failedIDs=sorted({r["id"] for r in records if not r["passed"]}))

details = [evaluate(r) for r in obs]
summary = {k:manifest[k] for k in ("mode","split","dataset","requestSHA","model","browser","plannedCalls","calls","hashes")}
summary["stickler"] = version("stickler-eval")
summary["scriptedOnly"] = stats([r for r in details if not r["trial"]])
if manifest["mode"] == "live":
    groups = {}
    for row, result in zip(obs,details):
        if row["trial"]:
            groups.setdefault(row["id"], []).append((row["replies"],result))
    assert len(groups) == manifest["modelCases"]
    unstable, failed = [], []
    for key, group in groups.items():
        assert sorted(r["trial"] for _,r in group)==[1,2,3]
        if not all(same(group[0][0],s) for s,_ in group):
            unstable.append(key)
        if not all(r["passed"] for _,r in group):
            failed.append(key)
    cards = [r["directCard"] for r in details if r["directCard"] is not None]
    summary["directCard"] = dict(n=len(cards),correct=sum(cards))
    summary["liveReplay"]=stats([r for r in details if r["trial"]])
    summary["byGroup"]={g:stats([r for r in details if r["trial"] and cases[r["id"]]["group"]==g])
                        for g in sorted({cases[k]["group"] for k in groups})}
    summary["threeTrials"]=dict(n=len(groups),identical=len(groups)-len(unstable),
        allPassed=len(groups)-len(failed),unstableIDs=unstable,failedIDs=failed)
    summary["deciderWithSecretMs"]=timing([r["elapsedMs"] for r in rows(root/"calls.jsonl")])

# No free text from users, paths, credentials, AWS IDs, budget or headers in this file.
(root/"share.json").write_text(json.dumps(dict(summary=summary,details=details),ensure_ascii=False,indent=2)+"\n")
print(json.dumps({k:v for k,v in summary.items() if k not in ("hashes","byGroup")},ensure_ascii=False))
