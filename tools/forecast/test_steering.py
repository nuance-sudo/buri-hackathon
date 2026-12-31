"""Synthetic checks. No model, external API or camera data required."""

import unittest

from .steering import statement


class SteeringTest(unittest.TestCase):
    def test_event_uses_only_assumed_window(self):
        text, steps = statement("event", "fireworks", {}, 0)
        self.assertIn("fireworks", text)
        self.assertEqual(steps, (41, 47))

    def test_prior_peak_and_direction_are_shared(self):
        offsets = {h: -20 if h >= 20 else 10 for h in range(5, 24)}
        sentence, steps = statement("history", "sanno", offsets, 100)
        self.assertEqual(steps, (44, 47))
        self.assertIn("downward", sentence)
        self.assertIn("0.2 of the context range", sentence)
        both, combined_steps = statement("both", "sanno", offsets, 100)
        self.assertTrue(both.endswith(sentence))
        self.assertEqual(steps, combined_steps)

    def test_unusable_history_does_not_steer(self):
        for offsets, span in [({}, 100), ({5: 90, 6: 90, 7: None, 8: 90}, 100),
                              (dict.fromkeys(range(5, 9), 1), 100),
                              (dict.fromkeys(range(5, 9), 10), 0)]:
            self.assertIsNone(statement("both", "sanno", offsets, span))

    def test_fireworks_ignores_daytime_peak(self):
        offsets = {h: 100 if h < 17 else 20 for h in range(5, 24)}
        self.assertEqual(statement("history", "fireworks", offsets, 100)[1], (41, 44))
