import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from tools.forecast.decider_smoke import QUESTIONS, decision_request, run_cases


def test_run_cases_scores_both_labels_using_only_announcement_text():
    cases = json.loads(
        (ROOT / "tools/forecast/decider_cases.json").read_text(encoding="utf-8")
    )
    announcements = []
    answers = iter(
        [
            {"setting": "indoor", "format": "seated"},
            {"setting": "indoor", "format": "walk_in"},
            {"setting": "outdoor", "format": "seated"},
            {"setting": "unknown", "format": "unknown"},
        ]
    )

    def predict(state):
        announcements.append(state)
        return next(answers)

    results = run_cases(cases, predict)

    assert announcements == [case["state"] for case in cases]
    assert [row["id"] for row in results] == [case["id"] for case in cases]
    assert [row["expected"] for row in results] == [case["expected"] for case in cases]
    assert [row["correct"] for row in results] == [True, False, False, True]
    assert results[1]["actual"] == {"setting": "indoor", "format": "walk_in"}


def test_run_cases_rejects_prediction_outside_label_choices():
    cases = [
        {
            "id": "sample",
            "state": "会場は後日お知らせします。",
            "expected": {"setting": "unknown", "format": "unknown"},
        }
    ]

    with pytest.raises(ValueError):
        run_cases(cases, lambda _: {"setting": "mixed", "format": "unknown"})


def test_decision_request_uses_the_same_choices_without_labels():
    state = "海辺の屋外広場で朝市を開催します。"
    body = decision_request(state)
    assert set(body) == {"input", "questions", "model"}
    assert body["input"] == state
    assert body["model"] == "gpt-6-luna"
    assert [q["name"] for q in body["questions"]] == list(QUESTIONS)
    for q in body["questions"]:
        instructions, criteria = QUESTIONS[q["name"]]
        assert q["type"] == "choice"
        assert q["instructions"] == instructions
        assert {c["value"]: c["description"] for c in q["choices"]} == criteria
