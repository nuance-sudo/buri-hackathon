"""Check input alignment and the operational rain blend with synthetic data."""
from datetime import date, timedelta
import unittest
from unittest.mock import patch

import numpy as np

from tools.forecast import rain_daily, rain_model

DAY = date(2027, 1, 9)


def daily_fixture():
    first = DAY - timedelta(days=rain_daily.PROFILE_LOOKBACK)
    dates = [(first + timedelta(days=i)).isoformat() for i in range(rain_daily.PROFILE_LOOKBACK)]
    counts = {day: {"01": [40] * 24, "02": [60] * 24} for day in dates[:14]}
    bundle = {
        "version": rain_daily.VERSION,
        "first": "2026-12-14",
        "last": DAY.isoformat(),
        "training_cutoff": "2026-12-12",
        "sites": ["01", "02"],
        "count_history": counts,
        "rain_history": {day: [0] * 24 for day in dates[:14]},
        "holidays": ["2027-01-01", "2027-01-11"],
        "year_lag": {DAY.isoformat(): {"01": [200] * 24, "02": [50] * 24}},
        "models": {"baseline": 80, "weather": 0},
        "factors": {"01": {"3": .8}},
    }
    payload = {
        "day": DAY.isoformat(),
        "contexts": {"01": [100] * (28 * 24), "02": [50] * (28 * 24)},
        "chronos": {"01": [120] * 24, "02": [70] * 24},
        "rain": [1.5] * 24,
    }
    return bundle, payload


class DailyRainTest(unittest.TestCase):
    def test_day_alignment_matches_study_feature_functions(self):
        bundle, payload = daily_fixture()
        payload["contexts"]["01"][-24] = None
        frame, today, rain = rain_daily.live_features(bundle, payload)
        actual = frame.actual.to_numpy().reshape(-1, 2, 24)
        self.assertEqual(actual[13, 0, 0], 40)  # D-30 comes from frozen history.
        self.assertEqual(actual[14, 0, 0], 100)  # D-29 starts the live context.
        self.assertTrue(np.isnan(actual[-5, 0, 0]))  # D-2's missing hour survives.
        self.assertTrue(np.isnan(actual[-4:, :, :]).all())  # D-1 onward has no observations.
        base = rain_model.baseline_features(frame)
        row = base.loc[today].iloc[0]
        self.assertEqual(row["two_days_after_off"], 1)
        self.assertEqual(row["year_lag"], 200)
        self.assertEqual(row["lag_d28"], 100)
        self.assertTrue(np.isnan(row["lag_d2"]))
        self.assertTrue(np.all(rain[today] == 1))

    def test_uses_archived_forecasts_only_through_two_days_before_target(self):
        bundle, payload = daily_fixture()
        payload["history"] = {"2027-01-07": [1.5] * 24, "2027-01-08": [0] * 24}
        _, _, rain = rain_daily.live_features(bundle, payload)
        grid = rain.reshape(-1, 2, 24)
        self.assertTrue(np.all(grid[-5] == 1))
        self.assertTrue(np.isnan(grid[-4]).all())

    def test_combined_applies_only_to_valid_daylight_slots(self):
        bundle, payload = daily_fixture()
        payload["rain"][7] = None
        payload["chronos"]["02"][10] = None

        class BoosterStub:
            def __init__(self, model_str):
                self.value = model_str

            def predict(self, features, num_threads):
                return np.full(len(features.index), self.value, dtype=float)

        with patch.object(rain_daily.lgb, "Booster", BoosterStub):
            prediction = rain_daily.predict(bundle, payload)
        self.assertEqual(prediction["01"][:5], [120.] * 5)
        self.assertEqual(prediction["01"][7], 120.)
        self.assertEqual(prediction["02"][10], None)
        # All eligible weekdays/weekend observations have level 100 for 01.
        # The baseline blend with the 0.8 rain factor is ((120+80)/2)*0.8.
        self.assertEqual(prediction["01"][12], 90.)
        self.assertTrue(all(v >= 0 or v is None for row in prediction.values() for v in row if v is not None))

    def test_unavailable_or_invalid_live_rain(self):
        bundle, payload = daily_fixture()
        payload["rain"] = [None] * 24
        self.assertEqual(rain_daily.predict(bundle, payload), payload["chronos"])
        payload["rain"][10] = -1
        with self.assertRaisesRegex(ValueError, "precipitation"):
            rain_daily.predict(bundle, payload)

    def test_reject_date_before_model_cutoff(self):
        bundle, payload = daily_fixture()
        bundle["training_cutoff"] = "2027-01-08"
        with self.assertRaisesRegex(ValueError, "outside the declared window"):
            rain_daily.predict(bundle, payload)


if __name__ == "__main__":
    unittest.main()
