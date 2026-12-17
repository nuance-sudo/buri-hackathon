import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import numpy as np
import pandas as pd

from . import prepare_weather, rain_model

FIRST = "2026-04-02"
LAST = "2026-04-04"
CUTOFF = "2026-03-31"
START = pd.Timestamp("2026-01-01")


class PrepareWeatherTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.paths = {name: root / name for name in
                      ("input.csv", "rain.csv", "rain.runs.json", "holidays.csv", "out.json")}
        dates = pd.date_range(START, CUTOFF)
        grid = pd.MultiIndex.from_product((dates, ["01", "02"], range(24)), names=rain_model.KEYS)
        frame = grid.to_frame(index=False)
        frame["date"] = frame["date"].dt.strftime("%Y-%m-%d")
        frame["actual"] = 50 + frame["hour"] * 2
        frame.loc[0, "actual"] = np.nan
        frame["holiday"] = 0
        frame["year_lag"] = np.nan
        frame[rain_model.INPUT_COLUMNS].to_csv(self.paths["input.csv"], index=False)
        rain = pd.MultiIndex.from_product((pd.date_range(START, LAST), range(24)),
                                          names=["date", "hour"]).to_frame(index=False)
        rain["date"] = rain["date"].dt.strftime("%Y-%m-%d")
        rain["rain"] = (rain["hour"] % 4) / 3
        rain.loc[rain.index[-1], "rain"] = np.nan
        rain.to_csv(self.paths["rain.csv"], index=False)
        self.write_ledger(rain_model.sha256(self.paths["rain.csv"]))
        self.paths["holidays.csv"].write_bytes(
            "国民の祝日・休日月日,国民の祝日・休日名称\n2026/1/1,元日\n2026/4/29,昭和の日\n".encode("cp932"))

    def write_ledger(self, digest):
        self.paths["rain.runs.json"].write_text(json.dumps({"sha256": digest, "mode": "as-of"}))

    def argv(self, **override):
        values = {"input": self.paths["input.csv"], "rain": self.paths["rain.csv"],
                  "rain-ledger": self.paths["rain.runs.json"], "holidays": self.paths["holidays.csv"],
                  "first": FIRST, "last": LAST, "cutoff": CUTOFF, "output": self.paths["out.json"]}
        values.update(override)
        return [token for key, value in values.items() for token in (f"--{key}", str(value))]

    def test_bundle(self):
        prepare_weather.main(self.argv())
        bundle = json.loads(self.paths["out.json"].read_text())
        self.assertEqual(list(bundle), [
            "version", "first", "last", "training_cutoff", "historical_forecast_mode",
            "sites", "factors", "rain_history", "holidays", "sources_sha256"])
        self.assertEqual(bundle["version"], "toyama-chronos-weather-v2")
        self.assertEqual(bundle["historical_forecast_mode"], "as-of")
        self.assertEqual(bundle["sites"], ["01", "02"])
        self.assertEqual(sorted(bundle["rain_history"]),
                         [d.strftime("%Y-%m-%d") for d in pd.date_range("2026-03-04", CUTOFF)])
        self.assertEqual(bundle["holidays"], [])
        self.assertEqual(set(bundle["sources_sha256"]), {"input", "rain", "rain_ledger", "holidays"})
        for site in bundle["sites"]:
            self.assertTrue(bundle["factors"][site])
            for value in bundle["factors"][site].values():
                self.assertTrue(.4 <= value <= 2.)
        values = bundle["rain_history"]["2026-03-31"]
        self.assertEqual(len(values), 24)
        self.assertTrue(all(v is None or 0 <= v <= 1 for v in values))

    def test_missing_rain_is_null(self):
        rain = pd.read_csv(self.paths["rain.csv"])
        rain.loc[(rain.date == "2026-03-10") & (rain.hour == 3), "rain"] = np.nan
        rain.to_csv(self.paths["rain.csv"], index=False)
        self.write_ledger(rain_model.sha256(self.paths["rain.csv"]))
        prepare_weather.main(self.argv())
        bundle = json.loads(self.paths["out.json"].read_text())
        self.assertIsNone(bundle["rain_history"]["2026-03-10"][3])

    def test_holidays_are_windowed(self):
        self.paths["holidays.csv"].write_bytes(
            "国民の祝日・休日月日,国民の祝日・休日名称\n2026/3/20,春分の日\n2026/4/4,テスト\n2026/4/29,昭和の日\n"
            .encode("cp932"))
        prepare_weather.main(self.argv())
        bundle = json.loads(self.paths["out.json"].read_text())
        self.assertEqual(bundle["holidays"], ["2026-03-20", "2026-04-04"])

    def test_refuses_overwrite(self):
        self.paths["out.json"].write_text("keep")
        with self.assertRaises(FileExistsError):
            prepare_weather.main(self.argv())
        self.assertEqual(self.paths["out.json"].read_text(), "keep")

    def test_ledger_hash_mismatch(self):
        self.write_ledger("0" * 64)
        with self.assertRaisesRegex(ValueError, "ledger"):
            prepare_weather.main(self.argv())
        self.assertFalse(self.paths["out.json"].exists())

    def test_unavailable_forecast_hour_is_missing(self):
        rain = pd.read_csv(self.paths["rain.csv"])
        rain = rain.drop(rain[(rain.date == "2026-03-10") & (rain.hour == 3)].index)
        rain.to_csv(self.paths["rain.csv"], index=False)
        self.write_ledger(rain_model.sha256(self.paths["rain.csv"]))
        prepare_weather.main(self.argv())
        bundle = json.loads(self.paths["out.json"].read_text())
        self.assertIsNone(bundle["rain_history"]["2026-03-10"][3])

    def test_cutoff_needs_label_delay(self):
        with self.assertRaises(ValueError):
            prepare_weather.main(self.argv(cutoff="2026-04-01"))

    def test_import_without_lightgbm(self):
        code = ("import sys; sys.modules['lightgbm'] = None\n"
                "import tools.forecast.prepare_weather\n"
                "assert 'tools.forecast.rain_daily' not in sys.modules")
        root = Path(__file__).resolve().parents[2]
        subprocess.run([sys.executable, "-c", code], cwd=root, check=True)


if __name__ == "__main__":
    unittest.main()
