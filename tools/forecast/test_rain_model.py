"""Run with python -m unittest tools.forecast.test_rain_model."""
import argparse
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np
import pandas as pd
from pandas.testing import assert_frame_equal

from tools.forecast import rain_model as model


class RainModelTest(unittest.TestCase):
    def test_missing_scores_and_availability_cutoff(self):
        days = pd.date_range("2026-04-01", periods=21)
        target = days[-2]
        keys = pd.MultiIndex.from_product([days, ["01", "02"], range(24)], names=model.KEYS)
        frame = keys.to_frame(index=False)
        frame["actual"] = np.arange(len(frame)) % 143
        frame["actual"] = frame["actual"].astype(float)
        frame.loc[(frame["date"] == days[2]) & (frame["location_id"] == "02"), "actual"] = np.nan
        frame["holiday"] = (frame["date"] == days[9]).astype(int)
        frame["year_lag"] = 10.0

        forecast = frame.loc[frame["location_id"] == "01", ["date", "hour"]].copy()
        forecast["rain"] = np.where(forecast["date"].dt.day % 2 == 0, 0.0, 1.0)
        forecast.loc[(forecast["date"] == target) & (forecast["hour"] == 7), "rain"] = np.nan

        with TemporaryDirectory() as scratch:
            base = Path(scratch)
            args = argparse.Namespace(input=base / "counts.csv", rain=base / "forecast.csv",
                                      output=base / "predictions.csv", manifest=None,
                                      fit_start=days[0], start=target, end=target)
            frame.to_csv(args.input, index=False)
            forecast.to_csv(args.rain, index=False)
            with patch.object(model, "ROUNDS", 4):
                model.run(args)
                original = pd.read_csv(args.output)
                manifest = json.loads(args.output.with_suffix(".json").read_text())
                self.assertEqual(manifest["output_rows"], 48)
                self.assertEqual(manifest["output_with_rain"], 46)
                self.assertEqual(manifest["cycles"][0]["latest_observed_label"],
                                 str((target - pd.Timedelta(days=2)).date()))
                np.testing.assert_array_equal(
                    original.loc[original.hour == 7, "weather"],
                    original.loc[original.hour == 7, "improved"],
                )
                self.assertTrue((original[["baseline", "improved", "weather"]] >= 0).all().all())

                frame.loc[frame["date"] >= target - pd.Timedelta(days=1), "actual"] = 9_999_999
                frame.to_csv(args.input, index=False)
                forecast.loc[forecast["date"] > target, "rain"] = 1.0
                forecast.to_csv(args.rain, index=False)
                model.run(args)
                assert_frame_equal(original, pd.read_csv(args.output))

    def test_rejects_duplicate_or_out_of_range_forecasts(self):
        frame = pd.DataFrame({"date": pd.to_datetime(["2026-04-05"]), "hour": [18]})
        with TemporaryDirectory() as scratch:
            path = Path(scratch) / "forecast.csv"
            for body in ("2026-04-05,18,0.8\n2026-04-05,18,0.4\n", "2026-04-05,18,1.8\n"):
                path.write_text("date,hour,rain\n" + body)
                with self.assertRaisesRegex(ValueError, "unique.*rain scores"):
                    model.read_rain(path, frame)
