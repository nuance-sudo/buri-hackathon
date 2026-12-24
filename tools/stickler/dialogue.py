"""Strict turn and dialogue evaluation for kanburi-dialogue-ja-1."""
from collections import Counter
from importlib.metadata import version
import json
from pathlib import Path
import sys

from score import differences, same


def evaluate(gold, rows):
    ids = [t["id"] for d in gold for t in d["turns"]]
    if not ids or len(set(ids)) != len(ids) or ids != [p["id"] for p in rows]:
        raise ValueError("Missing, duplicate, reordered or extra prediction")
    total, groups, details = Counter(), {}, []
    predictions = iter(rows)
    for d in gold:
        stats = Counter(dialogues=1, completed=0, passed=0, steps=0, wrong_map=0, errors=0)
        first = None
        prior = d["initial"]
        turns = []
        for t in d["turns"]:
            row = next(predictions)
            if not same(row["before"], prior):
                raise ValueError("Broken state chain at " + t["id"])
            actual, expected = row["actual"], t["expected"]
            changed = list(differences(expected, actual))
            wrong = not same(actual["state"], prior) and not same(actual["state"], expected["state"])
            ask = expected["action"] == "clarify"
            asked = actual["action"] == "clarify"
            stats.update(steps=1, passed=int(not changed), errors=int(actual["action"] == "error"),
                         wrong_map=int(wrong), state_match=int(same(actual["state"], expected["state"])),
                         extra_ask=int(asked and not ask), required_ask=int(ask),
                         safe_ask=int(ask and asked and same(actual["state"], prior)),
                         flagged=int(bool(row.get("risk"))))
            if t["input"]["type"] == "say":
                stats.update(utterances=1, utterances_passed=int(not changed))
            if changed and first is None:
                first = t["id"]
            turns.append({"id": t["id"], "changed": changed, "wrong_map": wrong})
            prior = actual["state"]
        stats["completed"] = int(first is None)
        stats["last_passed"] = int(not turns[-1]["changed"])
        total.update(stats)
        groups.setdefault(d["category"], Counter()).update(stats)
        details.append({"id": d["id"], "first_failure": first, "turns": turns})
    return {"stickler": version("stickler-eval"), "total": total, "groups": groups, "details": details}


if __name__ == "__main__":
    path, split = Path(sys.argv[1]), sys.argv[2]

    def load(name):
        return [json.loads(line) for line in (path / (name + ".jsonl")).read_text().splitlines()]

    result = evaluate(load(split + ".gold"), load("predictions"))
    (path / "score.json").write_text(json.dumps(result, indent=2, ensure_ascii=False))
    print(split, dict(result["total"]))
