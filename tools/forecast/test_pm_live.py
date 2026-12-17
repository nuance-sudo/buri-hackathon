"""Check the afternoon feature clocks, fallbacks and bundle versions with synthetic data."""

from datetime import date, datetime, timedelta
from hashlib import sha256
import json
from unittest import TestCase, main
from unittest.mock import Mock

from . import pm_live as live


DAY = date(2026, 12, 14)
NOON = datetime.fromisoformat("2026-12-14T12:10:00+09:00")


def when(hour):
    return datetime.combine(DAY, datetime.min.time(), live.JST) + timedelta(hours=hour)


def receipt(name, data, fetched=NOON):
    raw = json.dumps(data)
    return {"url": live.urls(DAY)[name], "fetched": fetched.isoformat(), "raw": raw,
            "sha256": sha256(raw.encode()).hexdigest()}


def weather():
    morning = {}
    for h, precipitation in ((9, .1), (10, .2), (11, .3), (12, 92)):
        morning[f"20261214{h:02d}0000"] = dict(
            prefNumber=55, observationNumber=102, precipitation1h=[precipitation, 0],
            snow=[1, 0], temp=[3, 0],
        )
    # 21:00 JST initialization of the preceding day.
    start = "2026-12-13T12:00:00+00:00"
    start = datetime.fromisoformat(start)
    timestamps = [(start + timedelta(hours=h)).isoformat()[:16] for h in range(48)]
    precipitation = [0.0] * 48
    precipitation[3 + 14] = .8
    precipitation[3 + 15] = None
    precipitation[3 + 24] = 1.7
    forecast = dict(latitude=36.70, longitude=137.21, utc_offset_seconds=0,
                    hourly_units={"precipitation": "mm"},
                    hourly={"time": timestamps, "precipitation": precipitation})
    return {"amedas": receipt("amedas", morning), "ifs": receipt("ifs", forecast)}


def model():
    site_alpha = {site: {"morning_forecast": 1.} for site in live.SITES}
    # Both sites share the same precipitation response. The roof group weakens it at 18.
    prior, factors = [], []
    for site in ("18", "24"):
        prior.append([site, "afternoon", "calibrated", [], 1., 80])
        factors.append([[site, True, 2, True], .8])
    return {"version": live.VERSION, "sites": live.SITES, "morning": prior, "forecast": factors,
            "site_alpha": site_alpha, "group_alpha": {"roof_interior": .5}}


class AfternoonForecastTest(TestCase):
    def setUp(self):
        chronos = {site: [100.] * 24 for site in live.SITES}
        chronos["08"][15] = None
        chronos["11"][16] = 0.
        chronos["20"] = [None] * 24
        self.request = {"day": DAY.isoformat(), "chronos": chronos,
                        "offline": True, "weather_inputs": weather()}
        self.fetch = Mock(side_effect=AssertionError("Offline network access"))
        self.bundle = model()

    def publish(self, now=lambda: NOON):
        return live.issue(self.bundle, self.request, now=now, fetch=self.fetch)

    def test_select_known_morning_and_forecast_time_boundaries(self):
        result = self.publish()
        self.assertEqual(result["status"], "published")
        self.assertAlmostEqual(result["morning"]["rain_mm"], .6)
        self.assertEqual(result["morning"]["depth_cm"], 1)
        self.assertEqual([r["observed_at_jst"][11:13] for r in result["observations"]], ["09", "10", "11"])
        self.assertEqual(result["forecast_mm"][13], .8)
        self.assertIsNone(result["forecast_mm"][14])
        self.assertEqual(result["forecast_mm"][23], 1.7)
        self.assertEqual(result["weather_inputs"], self.request["weather_inputs"])
        self.fetch.assert_not_called()

    def test_roof_adjustment_uses_forecast_only_and_keeps_gaps(self):
        result = self.publish()
        rows = {(row["location_id"], row["hour"]): row for row in result["rows"]}
        self.assertEqual(len(rows), 27 * 11)
        self.assertEqual(rows["18", 13]["method"], "roof")
        self.assertAlmostEqual(rows["18", 13]["weather"], 78.)
        self.assertAlmostEqual(rows["18", 13]["roof"], 89.)
        self.assertIsNone(rows["24", 13]["setting"])
        self.assertAlmostEqual(rows["24", 13]["latest"], 78.)
        for site in ("08", "11"):
            self.assertEqual(rows[site, 13]["latest"], rows[site, 13]["roof"])
            self.assertIsNone(rows[site, 13]["route_share"])
        self.assertIsNone(rows["08", 14]["route_share"])
        self.assertIsNone(rows["08", 15]["latest"])
        self.assertIsNone(rows["11", 15]["route_share"])
        self.assertEqual(rows["11", 16]["chronos"], 0.)
        self.assertNotEqual(rows["11", 16]["method"], "route")
        self.assertEqual(rows["11", 16]["latest"], rows["11", 16]["roof"])
        self.assertTrue(all(rows["20", h]["latest"] is None for h in live.HOURS))
        self.assertEqual(result["route_slots"], 0)
        self.assertEqual(result["model_version"], "toyama-afternoon-v2")
        self.assertTrue(all(row["route_share"] is None and row["method"] != "route" for row in result["rows"]))

    def test_bad_or_late_inputs_do_not_influence_prediction(self):
        self.request["weather_inputs"]["amedas"]["fetched"] = (NOON + timedelta(seconds=1)).isoformat()
        self.request["weather_inputs"]["ifs"]["sha256"] = "0" * 64
        result = self.publish()
        self.assertEqual(result["status"], "no_weather")
        self.assertEqual(set(result["errors"]), {"amedas", "ifs"})
        self.assertFalse(result["weather_inputs"])
        self.assertTrue(all(row["latest"] == row["chronos"] for row in result["rows"]))

    def test_unavailable_observations_fall_back_to_forecast(self):
        self.request["weather_inputs"].pop("amedas")
        result = self.publish()
        self.assertEqual(result["status"], "published")
        self.assertEqual(result["route_slots"], 0)
        self.assertIsNone(result["morning"]["rain_mm"])
        row = next(row for row in result["rows"] if row["location_id"] == "08" and row["hour"] == 13)
        self.assertEqual(row["weather_method"], "forecast_only")
        self.fetch.assert_not_called()

    def test_noon_and_model_training_boundaries(self):
        with self.assertRaisesRegex(ValueError, "noon hour"):
            self.publish(now=lambda: when(13))
        self.request["day"] = max(live.FIT_THROUGH, live.TRAIN[1]).isoformat()
        with self.assertRaisesRegex(ValueError, "training period"):
            self.publish()

    def test_legacy_bundle_ignores_route_model(self):
        self.bundle.update(version="toyama-afternoon-v1", route_model="fixture", route_slots=5)
        result = self.publish()
        self.assertEqual(result["model_version"], "toyama-afternoon-v2")
        self.assertEqual(result["route_slots"], 0)
        self.assertTrue(all(row["route_share"] is None for row in result["rows"]))

    def test_unknown_bundle_version_is_rejected(self):
        self.bundle["version"] = "toyama-afternoon-v3"
        with self.assertRaisesRegex(ValueError, "Unexpected afternoon model bundle"):
            self.publish()


if __name__ == "__main__":
    main()
