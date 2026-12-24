"""Reproduce the offline comparison from the two 2026-12-24 SageMaker archives."""
import csv
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import ZipFile


def source(archive, member):
    # The initial scoring pass is archived in a subdirectory. Only read the
    # exact final member. No extraction or execution of code from the archive.
    with ZipFile(archive) as z:
        return z.read(member).decode("utf-8-sig")


def run(script, *args):
    result = subprocess.check_output(["node", "tools/conversation-eval/" + script, *args], text=True)
    return Path(result.splitlines()[0])


def load(path):
    return json.loads(path.read_text())


def differences(before, after):
    return {"improved": sorted(before - after), "regressed": sorted(after - before)}


def compare(impact, dialogue):
    root = Path(".artifacts/conversation")
    root.mkdir(parents=True, exist_ok=True)
    folder = Path(tempfile.mkdtemp(dir=root, prefix="paired-"))
    primary = folder / "primary.jsonl"
    extra = folder / "extra.jsonl"
    for file, member, count in [(primary, "data/records.jsonl", 19), (extra, "decisions-results.jsonl", 29)]:
        content = source(impact, "decisions-routing-impact-20261224/" + member)
        ids = [json.loads(line)["id"] for line in content.splitlines()]
        if len(ids) != count or len(set(ids)) != count:
            raise ValueError("Unexpected replay rows")
        file.write_text(content)

    a = run("rules-first.mjs", primary)
    b = run("rules-first.mjs", primary, extra)
    result = {"before": str(a), "after": str(b)}
    for key, filename in [("regression", "regression.stickler.json"), ("new01", "new01.revised.json")]:
        old, new = load(a / filename), load(b / filename)
        def errors(score):
            return {t["id"] for t in score["errors"] if t["changed"]}
        result[key] = {"before": old["task"], "after": new["task"],
                       "routed": sum(bool(r.get("routed")) for r in load(b / (key + ".json"))["results"]),
                       **differences(errors(old), errors(new))}

    content = source(dialogue, "decisions-dialogue-routing-20261224/results.csv")
    rows = [dict(id=r["id"], text=r["utterance"], base=json.loads(r["before"]), choice=r["predicted"])
            for r in csv.DictReader(io.StringIO(content)) if r["split"] == "dev" and r["call_number"]]
    if len(rows) != 28 or len({r["id"] for r in rows}) != 28:
        raise ValueError("Expected 28 distinct development decisions")
    # There is no span extraction log for this utterance. Bracket the effect
    # with paired fixtures, not a prediction inferred from the ground truth.
    edit, = [r for r in rows if r["id"] == "edit-01-02"]
    if edit["text"][11:15] != "13時台":
        raise ValueError("Changed span fixture")
    for variant, direct in [("ask", {"ask": True}), ("hour", {"purpose": "read.value", "picks": [
            {"field": "time", "op": "SET", "span": "T11_15", "meaning": "hour"}]})]:
        edit["direct"] = direct
        file = folder / (variant + ".jsonl")
        file.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
        a = run("dialogue/run.mjs", "dev", file, "--primary-only")
        b = run("dialogue/run.mjs", "dev", file)
        old, new = load(a / "score.json"), load(b / "score.json")
        def failed(score):
            return {d["id"] for d in score["details"] if d["first_failure"]}
        predictions = [json.loads(s) for s in (b / "predictions.jsonl").read_text().splitlines()]
        result[variant] = {"before": old["total"], "after": new["total"], "paths": [str(a), str(b)],
                           "changed_base": [r["id"] for r in predictions if r.get("changedBase")],
                           "routed": sum(r.get("route") not in (None, "direct") for r in predictions),
                           **differences(failed(old), failed(new))}
    (folder / "comparison.json").write_text(json.dumps(result, indent=2))
    print(folder)
    if any(r["regressed"] for r in result.values() if isinstance(r, dict)):
        raise SystemExit("Regression detected. Inspect comparison.json")


if __name__ == "__main__":
    compare(*sys.argv[1:])
