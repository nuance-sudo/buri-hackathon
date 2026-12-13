from copy import deepcopy
import csv
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from tools.forecast import snow_adjust, snow_live
from tools.forecast.weather_obs import JST

DAY = date(2026, 12, 14)
PRIOR = DAY - timedelta(days=1)
NOW = datetime(2026, 12, 13, 21, 10, tzinfo=JST)


def fresh_request(*, snowfall=None, depth=0):
    init = datetime(2026, 12, 13, tzinfo=timezone.utc)
    timeline = [(init + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M") for h in range(48)]
    forecast = {
        "latitude": 36.73, "longitude": 137.24, "utc_offset_seconds": 0,
        "hourly_units": {"precipitation": "mm", "snowfall": "cm"},
        "hourly": {
            "time": timeline,
            "precipitation": [0.6] * 48,
            "snowfall": [0.] * 16 + ([0.] * 24 if snowfall is None else snowfall) + [0.] * 8,
        },
    }
    observations = {
        "20261213150000": {"prefNumber": 55, "observationNumber": 102, "snow": [depth, 0]},
        "20261213151000": {"prefNumber": 55, "observationNumber": 102, "snow": [999, 0]},
    }
    urls = snow_live.source_urls(PRIOR)
    return {
        "day": DAY.isoformat(),
        "base": {site: [100.] * 24 for site in snow_live.SITE_IDS},
        "offline": True,
        "weather_inputs": {
            key: receipt(urls[key], payload, NOW - timedelta(minutes=1))
            for key, payload in (("forecast", forecast), ("depth", observations))
        },
    }


def receipt(url, payload, fetched_at):
    raw = json.dumps(payload, separators=(",", ":"))
    return {
        "url": url, "fetched_at_jst": fetched_at.isoformat(), "raw": raw,
        "sha256": hashlib.sha256(raw.encode()).hexdigest(),
    }


def fixture_bundle():
    return {
        "version": snow_live.VERSION,
        "sites": list(snow_live.SITE_IDS),
        "training_cutoff": "2026-03-31",
        "latest_training_observation": "2026-03-30",
        "coefficients": {
            "01": {"wet": {
                "snow": {"rain_only": 0.8, "rain_snow": 0.6, "snow_slots": 24},
                "cover": {"rain_only": 0.8, "rain_snow": 0.72, "snow_slots": 24},
            }},
        },
    }


class LiveSnowTests(unittest.TestCase):
    def predict(self, request, bundle=None):
        return snow_live.predict(fixture_bundle() if bundle is None else bundle, request, lambda: NOW)

    def test_snow_and_snow_cover_adjust_rain_forecast_with_distinct_ratios(self):
        forecast_snow = [0.] * 24
        forecast_snow[5:8] = [0.2, 0.4, None]
        request = fresh_request(snowfall=forecast_snow, depth=1)
        request["base"]["01"][6] = None
        response = self.predict(request)
        rows = {(row["location_id"], row["hour"]): row for row in response["rows"]}
        self.assertEqual(response["status"], "published")
        self.assertEqual(len(rows), 27 * 24)
        self.assertEqual(response["previous_depth_cm"], 1)
        self.assertEqual(rows["01", 4]["latest"], 100.)
        self.assertEqual(rows["01", 5]["group"], "snow")
        self.assertAlmostEqual(rows["01", 5]["latest"], 100. * .6 / .8)
        self.assertIsNone(rows["01", 6]["latest"])
        self.assertEqual(rows["01", 7]["group"], "unknown")
        self.assertEqual(rows["01", 7]["latest"], 100.)
        self.assertEqual(rows["01", 8]["group"], "cover")
        self.assertAlmostEqual(rows["01", 8]["latest"], 100. * .72 / .8)
        self.assertEqual(rows["02", 8]["latest"], 100.)

    def test_offline_without_saved_weather_preserves_base_and_never_fetches(self):
        request = fresh_request()
        del request["weather_inputs"]
        request["base"]["01"][0] = 0
        with patch.object(snow_live, "collect", side_effect=AssertionError("Unexpected network I/O")):
            response = self.predict(request)
        self.assertEqual(response["status"], "no_weather")
        self.assertTrue(all(row["base"] == row["latest"] for row in response["rows"]))
        self.assertEqual(response["rows"][0]["latest"], 0)

    def test_bare_pavement_and_invalid_snow_observations(self):
        request = fresh_request()
        response = self.predict(request)
        self.assertEqual(response["status"], "published")
        self.assertTrue(all(row["group"] == "bare" and row["base"] == row["latest"] for row in response["rows"]))
        prior, _ = json.loads(request["weather_inputs"]["depth"]["raw"]).values()
        prior["snow"] = [45, 1]
        request["weather_inputs"]["depth"] = receipt(
            snow_live.source_urls(PRIOR)["depth"], {"20261213150000": prior}, NOW,
        )
        response = self.predict(request)
        self.assertEqual(response["status"], "no_weather")
        self.assertIsNone(response["previous_depth_cm"])
        self.assertTrue(all(row["base"] == row["latest"] for row in response["rows"]))

    def test_checks_hash_and_rejects_weather_received_after_issue(self):
        request = fresh_request()
        corrupt = deepcopy(request)
        corrupt["weather_inputs"]["forecast"]["raw"] += " "
        with self.assertRaisesRegex(ValueError, "invalid.*issue window"):
            self.predict(corrupt)
        for source in ("forecast", "depth"):
            with self.subTest(source=source):
                late = deepcopy(request)
                late["weather_inputs"][source]["fetched_at_jst"] = (NOW + timedelta(minutes=1)).isoformat()
                with self.assertRaisesRegex(ValueError, "invalid.*issue window"):
                    self.predict(late)
        late = NOW + timedelta(days=1)
        with self.assertRaisesRegex(ValueError, "before the target"):
            snow_live.predict(fixture_bundle(), request, lambda: late)

    def test_reads_the_jst_hour_end_including_following_midnight(self):
        request = fresh_request(snowfall=[float(h) for h in range(24)])
        response = self.predict(request)
        self.assertEqual(response["forecast_snow_cm_smoothed"][:2], [.25, 1.])
        self.assertEqual(response["forecast_snow_cm_smoothed"][-2:], [22., 22.75])
        url = snow_live.source_urls(PRIOR)["forecast"]
        forecast = json.loads(request["weather_inputs"]["forecast"]["raw"])
        forecast["hourly"]["time"][39] = "2026-12-14T16:00"
        request["weather_inputs"]["forecast"] = receipt(url, forecast, NOW)
        with self.assertRaisesRegex(ValueError, "hourly timeline"):
            self.predict(request)

    def test_fit_uses_only_through_the_cutoff_and_reuses_study_shrinkage(self):
        with TemporaryDirectory() as temp:
            path = Path(temp) / "fit.csv"
            with path.open("w", encoding="utf-8", newline="") as stream:
                writer = csv.writer(stream)
                writer.writerow(snow_adjust.FIELDS)
                writer.writerows([
                    ("2026-03-29", "01", 6, 80, 90, 0.6, 0.2, 0),
                    ("2026-03-30", "01", 6, 100, 90, 0.6, 0, 0),
                    ("2026-04-01", "01", 6, 10000, 90, 0.6, 0.2, 0),
                ])
            bundle = snow_live.train(path, date(2026, 3, 31))
        group = bundle["coefficients"]["01"]["wet"]["snow"]
        expected_rain = snow_adjust.factor([.9, 1.1], 1.)
        self.assertEqual(bundle["latest_training_observation"], "2026-03-30")
        self.assertEqual(group["snow_slots"], 1)
        self.assertEqual(group["rain_only"], expected_rain)
        self.assertEqual(group["rain_snow"], snow_adjust.factor([.9], expected_rain))
        bundle["training_cutoff"] = PRIOR.isoformat()
        with self.assertRaisesRegex(ValueError, "training cutoff"):
            self.predict(fresh_request(), bundle)


if __name__ == "__main__":
    unittest.main()
