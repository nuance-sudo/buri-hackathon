import unittest

from score import evaluate, same, score


class EvaluationTest(unittest.TestCase):
    def setUp(self):
        self.gold = [{"id": str(i), "category": "place", "intent": "read"} for i in range(3)]
        self.obs = [
            {"id": "0", "arm": "rule", "first": "read", "confidence": .8},
            {"id": "1", "arm": "rule", "first": "other", "confidence": .9},
            {"id": "2", "arm": "rule", "first": None},
        ]
        self.meta = dict(mode="import", stage="holdout", gold=self.gold, threshold=.8)

    def test_confidence(self):
        result = evaluate(self.meta, None, reversed(self.obs))["rule"]
        self.assertEqual(result["initial"], 1)
        self.assertIsNone(result["task"])
        confidence = result["confidence"]
        self.assertEqual(confidence["count"], 2)
        self.assertAlmostEqual(confidence["brier_score"], .425)
        self.assertEqual(confidence["auroc"], 0)
        self.assertEqual(confidence["cuts"], [dict(threshold=.8, accepted=1, wrong=1, deferred=2, accuracy=0)])
        self.meta["stage"] = "calibration"
        self.assertEqual(len(evaluate(self.meta, None, self.obs)["rule"]["confidence"]["cuts"]), 4)

    def test_invalid_input(self):
        for rows in [[], self.obs[:-1], self.obs * 2, self.obs + [dict(self.obs[0], id="x")],
                     self.obs + [dict(self.obs[0], arm="B")], [dict(self.obs[0], confidence=2), *self.obs[1:]]]:
            with self.assertRaises(ValueError):
                evaluate(self.meta, None, rows)

    def test_answer(self):
        self.assertFalse(same(True, 1))
        answer = {"clarify": "intent", "conditions": {"age": None, "site": "09"}}
        gold = [dict(self.gold[0], expected=answer)]
        pred = {"0": {"answer": answer}}
        result = score(gold, pred, [.8])
        self.assertEqual(result["task"], 1)
        self.assertIsNone(result["confidence"]["auroc"])
        pred["0"]["answer"] = dict(answer, conditions={"site": "09"})
        result = score(gold, pred, [.8])
        self.assertEqual(result["task"], 0)
        self.assertEqual(result["errors"][0]["changed"], ["conditions.age"])

    def test_legacy_mismatch(self):
        meta = dict(self.meta, mode="offline", hash="a", gold=[
            dict(r, expected={"conditions": {}, "clarify": None}) for r in self.gold])
        summary = dict(mode="offline", hash="a", stage="holdout", exhausted=False,
                       summaries={"rule": {"initial": {"correct": 2, "total": 3}}})
        with self.assertRaisesRegex(ValueError, "score.ts"):
            evaluate(meta, summary, self.obs)
