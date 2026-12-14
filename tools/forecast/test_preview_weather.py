"""Synthetic checks for the optional offline replay. No live data or service access."""
import unittest
from unittest.mock import patch

from tools.forecast import preview_weather as weather


class ReplayTest(unittest.TestCase):
    def setUp(self):
        self.day = "2026-12-06"
        self.sites = list(weather.snow_live.SITE_IDS)
        self.blend = {
            "training_cutoff": "2026-12-04", "sites": self.sites,
            "count_history": {"2026-12-04": {}}, "rain_history": {"2026-12-04": []},
        }
        self.snow = {
            "training_cutoff": "2026-03-31", "latest_training_observation": "2026-03-30",
            "version": weather.snow_live.VERSION, "sites": self.sites,
            "coefficients": {"01": {"wet": {"snow": {"rain_only": 1., "rain_snow": .8}}}},
        }
        self.inputs = {self.day: {
            "rain": [1.] * 24, "previous_depth_cm": 0, "run_utc": "2026-12-05T06:00",
            "forecast_mm_smoothed": [1.] * 24, "forecast_snow_cm_smoothed": [1.] * 24,
        }}

    def replay(self):
        return weather.replay([{"day": self.day}], self.inputs, self.blend, self.snow)[self.day]

    @patch.object(weather.rain_daily, "predict")
    def test_snow_requires_daytime_rain_and_history_stops_two_days_before(self, predict):
        predict.return_value = {"01": [10.] * 22 + [None, 0.]}
        self.inputs[self.day]["rain"][6] = None
        self.inputs["2026-12-04"] = {"rain": [0.] * 24, "run_utc": "2026-12-03T06:00"}
        self.inputs["2026-12-05"] = {"rain": [5.] * 24, "run_utc": "2026-12-04T06:00"}
        result = self.replay()
        self.assertEqual(predict.call_args.args[1]["history"], {"2026-12-04": [0.] * 24})
        self.assertEqual(result["values"]["01"], [10.] * 5 + [8., 10.] + [8.] * 15 + [None, 0.])

    @patch.object(weather.rain_daily, "predict", return_value={"01": [20.] * 24})
    def test_unavailable_forecast_keeps_counts(self, predict):
        self.inputs[self.day].update(rain=[None] * 24, run_utc="")
        self.assertEqual(self.replay()["values"]["01"], [20.] * 24)

    def test_rejects_late_training_or_run(self):
        for model in (self.snow, self.blend):
            with patch.dict(model, training_cutoff="2026-12-05"), self.assertRaisesRegex(ValueError, "Training"):
                self.replay()
        self.inputs[self.day]["run_utc"] = "2026-12-06T00:00"
        with self.assertRaisesRegex(ValueError, "prior-day"):
            self.replay()
