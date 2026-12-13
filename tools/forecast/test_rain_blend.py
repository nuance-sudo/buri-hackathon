"""Synthetic tests for the optional local forecast study."""
import unittest

import numpy as np
import pandas as pd

from tools.forecast.rain_blend import combine, factors
from tools.forecast.rain_model import KEYS


class BlendTest(unittest.TestCase):
    def setUp(self):
        dates = pd.date_range("2026-01-01", periods=60)
        self.start = dates[-2]
        index = pd.MultiIndex.from_product([dates, ["01", "02"], range(24)], names=KEYS)
        self.frame = index.to_frame(index=False)
        self.frame["actual"] = 100.
        self.rain = (self.frame.date.dt.day % 3 == 0).to_numpy(dtype=float)
        self.frame.loc[(self.frame.location_id == "01") & (self.rain == 1), "actual"] = 50
        self.rain[self.frame.date >= self.start] = 1.

    def test_only_through_two_days_ago(self):
        first = self.frame.date == self.start
        before = factors(self.frame, self.rain, self.start)
        self.assertLess(before[first & (self.frame.location_id == "01") & (self.frame.hour == 12)].item(), 1.)
        self.assertTrue((before[self.frame.location_id == "02"] == 1.).all())
        self.frame.loc[self.frame.date >= self.start - pd.Timedelta(days=1), "actual"] = 10000
        self.rain[self.frame.date > self.start] = 0
        after = factors(self.frame, self.rain, self.start)
        np.testing.assert_array_equal(before[first], after[first])

    def test_forecast_gaps_and_grid(self):
        grid = self.frame.loc[self.frame.date >= self.start, KEYS].reset_index(drop=True)
        trees = grid.assign(baseline=200., improved=140., weather=140.)
        chronos = grid.assign(chronos=100.)
        self.rain[:] = np.nan
        result = combine(self.frame, self.rain, trees, chronos)
        self.assertTrue((result.calibrated == 150.).all())
        self.assertTrue((result.combined == 145.).all())
        with self.assertRaises(ValueError):
            combine(self.frame, self.rain, trees.iloc[1:], chronos)
        with self.assertRaises(ValueError):
            combine(self.frame, self.rain, trees, chronos.iloc[1:])

        chronos.loc[0, "chronos"] = np.nan
        result = combine(self.frame, self.rain, trees, chronos)
        self.assertTrue(pd.isna(result.loc[0, "combined"]))
        self.assertEqual(result.loc[0, "weather_only"], 140.)
        chronos.loc[0, "chronos"] = np.inf
        with self.assertRaises(ValueError):
            combine(self.frame, self.rain, trees, chronos)

    def test_selection_ignores_later_scores_and_zero_denominator(self):
        from tools.forecast.rain_blend import CANDIDATES, comparison
        dates = self.frame.date.drop_duplicates().iloc[-3:].tolist()
        grid = self.frame.loc[(self.frame.date >= dates[0]), KEYS].copy()
        grid["chronos"] = 95.
        for name in CANDIDATES:
            grid[name] = 75.
        grid["weather_mix"] = np.where(grid.date == dates[0], self.frame.loc[grid.index, "actual"], 0)
        self.frame.loc[self.frame.date == dates[2], "actual"] = 0
        scores = comparison(self.frame, grid, dates[0], dates[1])
        self.assertEqual(scores["selected"], "weather_mix")
        self.assertEqual(scores["scores"]["selection"]["n"], 38)
        self.assertIsNone(scores["scores"]["last"]["models"]["reference"]["wape_pct"])
