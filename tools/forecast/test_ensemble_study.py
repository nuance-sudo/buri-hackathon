"""Synthetic, offline tests for the matched Small/Mini replay."""
from datetime import timedelta
import unittest

import numpy as np
import pandas as pd

from tools.forecast import chronos, ensemble_predict, ensemble_study as study


class ReplayTests(unittest.TestCase):
    def test_context_excludes_yesterday_and_today(self):
        days = pd.date_range("2026-10-01", periods=30)
        frame = pd.DataFrame(dict(date=days, location_id="01", hour=23, actual=range(30)))

        def medians(contexts, horizon):
            self.assertEqual(horizon, 48)
            self.assertEqual(len(contexts[0]), 672)
            self.assertEqual(contexts[0][-1], 27)
            self.assertTrue(np.isnan(contexts[0][-2]))
            return [list(range(horizon))]

        def model(history, day, sites):
            return chronos.forecast(history, day, sites, medians)

        output = list(ensemble_predict.replay(frame, model, days[-1:]))
        self.assertEqual([v for _, _, _, v in output], list(range(24, 48)))

    def test_zero_missing_and_pairing(self):
        rows = pd.DataFrame(dict(hour=[5, 23, 3, 12, 11], actual=[0, 10, 50, 20, 15],
                                 week=[1, 2, 3, np.nan, 4], mini_combined=5.,
                                 small=[2, 5, 20, 25, np.nan]))
        names = ["mini_combined", "small"]
        group = study.common(rows, names)
        score = study.metrics(group, names).set_index("model").loc["small"]
        self.assertEqual([score.n, score.mae, score.bias, score.wape_pct], [2, 3.5, -1.5, 70])
        self.assertTrue(study.metrics(group.head(1), names).wape_pct.isna().all())

    def test_selection_ignores_unreleased_and_evaluation_labels(self):
        rows = pd.DataFrame(dict(date=[study.FIT_END + timedelta(days=d) for d in range(3)],
                                 hour=5, week=10, actual=[1, 99, 99], tree_0=1, weather_50=99))
        chosen = study.select(rows, ["tree_0", "weather_50"])
        self.assertEqual(chosen["best"], "tree_0")
        self.assertEqual(chosen["through"], "2026-10-30")
        self.assertEqual(chosen["n"], 1)

    def test_both_models_use_the_same_trees_and_forecast_grid(self):
        days = pd.date_range("2026-09-01", "2026-12-12")
        frame = pd.MultiIndex.from_product([days, ["01"], range(24)], names=study.KEYS).to_frame(index=False)
        frame["actual"] = 10
        trees = frame.loc[frame.date >= "2026-10-01", study.KEYS].reset_index(drop=True)
        trees = trees.assign(baseline=20., improved=15., weather=12.)
        mini = trees[study.KEYS].assign(chronos=10.)
        small = trees[study.KEYS].assign(chronos=16.)
        small.loc[5, "chronos"] = np.nan
        result = study.assemble(frame, np.zeros(len(frame)), trees, mini, small)
        self.assertTrue(np.isnan(result.small_combined.iloc[5]))
        self.assertEqual(result.mini_combined.iloc[6], 13.5)
        self.assertEqual(result.small_combined.iloc[6], 15.)
        pd.testing.assert_series_equal(result.tree_50, result.small_reference, check_names=False)
        pd.testing.assert_series_equal(result.weather_50, result.small_combined, check_names=False)

    def test_missing_snow_and_snowfall_are_distinct(self):
        rows = pd.DataFrame(dict(date=pd.date_range("2026-12-05", periods=2), location_id="01",
                                 hour=6, small_combined=100.))
        bundle = {"version": study.snow_live.VERSION, "training_cutoff": "2026-03-31",
                  "coefficients": {"01": {"wet": {"snow": {"rain_only": 1., "rain_snow": .8}}}}}
        study.add_snow(rows, bundle, {"2026-12-06": {
            "forecast_mm_smoothed": [1.] * 24, "forecast_snow_cm_smoothed": [.2] * 24,
            "previous_depth_cm": 0,
        }})
        self.assertEqual(rows.snow_group.tolist(), ["missing", "snow"])
        self.assertEqual(rows.small_snow.tolist(), [100., 80.])
