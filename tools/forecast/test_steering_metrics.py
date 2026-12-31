"""Synthetic checks for the steering experiment's common evaluation rows."""

import unittest

from .steering_metrics import MODELS, summarize


class SteeringMetricsTest(unittest.TestCase):
    row = {
        "date": "2026-08-01",
        "series_id": "fireworks",
        "location_id": "01",
        "hour": 19,
        "observed": 100,
        "base": 80,
        "rule": 90,
        "event": 105,
        "history": 95,
        "both": 100,
    }

    def test_scores_all_models_on_the_same_slots(self):
        rows = [
            self.row,
            dict(self.row, hour=20, base=110),
            dict(self.row, date="2026-11-01", series_id="marathon", observed=0, base=0),
        ]
        summary = summarize(rows)
        self.assertEqual(tuple(summary["all"]), MODELS)
        self.assertEqual(summary["all"]["base"], {"n": 3, "mae": 10, "wape": 15, "bias": -10 / 3})
        self.assertEqual(summary["by_event"]["fireworks"]["both"]["mae"], 0)
        self.assertEqual(summary["by_day"]["2026-08-01"]["base"]["bias"], -5)
        self.assertEqual(summary["by_event"]["marathon"]["base"]["n"], 1)
        self.assertIsNone(summary["by_day"]["2026-11-01"]["base"]["wape"])

    def test_invalid_rows_are_rejected(self):
        cases = [
            [],
            [self.row, dict(self.row, series_id="marathon")],
            [dict(self.row, observed=-1)],
            [dict(self.row, base=float("inf"))],
            [dict(self.row, event=float("nan"))],
            [dict(self.row, rule=None)],
            [dict(self.row, history=True)],
            [dict(self.row, hour=24)],
        ]
        for rows in cases:
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                summarize(rows)
