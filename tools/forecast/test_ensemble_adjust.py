"""Synthetic checks for event scores on a shared replay cohort."""
import unittest

import pandas as pd

from tools.forecast.ensemble_adjust import add_games


def event(day):
    return {
        "id": f"game-{day}", "date": day, "sites": ["01"], "kind": "game",
        "start": "15:00", "end": None, "status": "scheduled",
        "source": "https://example.test/schedule",
        "published_at": "2026-09-20T12:00:00+09:00", "fetched_at": "2026-12-13T19:00:00+09:00",
    }


class EventComparisonTest(unittest.TestCase):
    def test_late_schedule_is_exploratory_and_october_31_is_unavailable(self):
        days = ["2026-10-03", "2026-10-31", "2026-11-07", "2026-12-12"]
        rows = pd.DataFrame(dict(date=pd.to_datetime(days), location_id="01", hour=15,
                                 actual=[20, 500, 500, 0], small_snow=10.))
        result = add_games(rows, [event(day) for day in days], "2026-11-01")
        self.assertEqual(result.small_strict.tail(2).tolist(), [10, 10])
        self.assertEqual(result.small_published.tail(2).tolist(), [12, 12])
        self.assertFalse(result.game_strict.tail(2).any())
        self.assertTrue(result.game_published.tail(2).all())
