import sys
from datetime import date
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from tools.forecast.event_adjust import exposures, replay


FIRST_TEST = date(2026, 11, 21)


def event(day="2026-11-21", *, kind="game", start="11:30", end=None, **fields):
    return {
        "id": f"{kind}-{day}",
        "date": day,
        "kind": kind,
        "start": start,
        "end": end,
        "sites": ["07"],
        "status": "scheduled",
        "published_at": "2026-11-05T10:00:00+09:00",
        "fetched_at": "2026-11-05T12:00:00+09:00",
        "source": "https://example.test/event",
        **fields,
    }


def reading(day="2026-11-21", *, site="07", hour=11, actual="100", base="100"):
    return {
        "date": day, "location_id": site, "hour": str(hour),
        "actual": actual, "combined": base,
    }


def test_clip_game_window_and_combine_non_game_rates_without_double_counting():
    game = event(start="00:05")
    market = event(kind="local", start="02:00", end="04:00")
    large = event(kind="large", start="04:00", end="06:00")
    grid = exposures([game, market, large])
    assert sorted(hour for site, hour in grid if site == "07") == list(range(8))
    assert (grid["07", 0]["offset"], grid["07", 0]["rate"]) == (0, 0.0)
    assert grid["07", 2] == {
        "offset": 2, "rate": 0.2,
        "ids": [game["id"], market["id"], large["id"]],
    }
    assert (grid["07", 7]["offset"], grid["07", 7]["rate"]) == (None, 0.2)
    assert sorted(h for _, h in exposures([event(start="23:30")])) == [21, 22, 23]


def test_overlapping_games_at_same_camera_hour_are_rejected():
    with pytest.raises(ValueError, match="Overlapping games"):
        exposures([event(), event(id="another", start="15:00")])
    different_camera = event(id="another", sites=["10"])
    grid = exposures([event(), different_camera])
    assert grid["07", 11]["offset"] == grid["10", 11]["offset"] == 0


def test_fitted_profile_uses_only_labels_released_by_first_issue():
    dates = ["2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22"]
    events = [event(day) for day in dates]
    rows = [
        reading(dates[3], actual="must not be read"),
        reading(dates[1], actual="must not be read"),
        reading(dates[2], actual="must not be read"),
        reading(dates[0], actual="150"),
        reading(dates[0], hour=12, actual=""),
        reading(dates[0], site="08", actual="200"),
        reading(dates[2], hour=12),
        reading(dates[2], site="08"),
    ]
    out = list(replay(events, rows, FIRST_TEST, "strict"))
    assert [row["date"] for row in out] == [dates[3], dates[2], dates[2], dates[2]]
    for chosen in out[:2]:
        assert chosen["samples"] == 1
        assert chosen["base"] == chosen["rule"] == 100
        assert chosen["blanket"] == pytest.approx(110)
        assert chosen["mixed"] == chosen["games_only"] == pytest.approx(110)
    for chosen in out[2:]:
        assert chosen["samples"] == 0
        assert chosen["mixed"] == chosen["games_only"] == 100
    assert out[2]["offset"] == 1
    assert out[3]["offset"] is None


def test_preserves_zero_and_clips_negative_adjustments():
    events = [event("2026-11-19"), event()]
    out = list(replay(events, [
        reading("2026-11-19", actual="0", base="200"),
        reading(base="30"),
        reading(hour=12, base=""),
        reading(hour=13, base="0"),
    ], FIRST_TEST, "strict"))
    assert [row["hour"] for row in out] == [11, 13]
    assert out[0]["samples"] == 1
    assert out[0]["mixed"] == out[0]["games_only"] == 0
    assert out[1]["base"] == out[1]["mixed"] == 0


def test_cancellation_and_event_type_affect_predictions():
    cancelled = event(status="cancelled", published_at="2026-11-19T15:00:00+09:00",
                      fetched_at="2026-11-19T16:00:00+09:00")
    large = event(kind="large", start="10:00", end="11:00")
    row, = replay([event(), cancelled, large], [reading()], FIRST_TEST, "strict")
    assert row["offset"] is None and row["events"] == large["id"]
    assert row["games_only"] == 100
    assert row["rule"] == row["mixed"] == 120
    assert row["blanket"] == pytest.approx(110)


@pytest.mark.parametrize("bad_row", [
    reading(hour=24), reading(site=""), reading(base="nan"), reading(base="-1"),
])
def test_invalid_rows_are_rejected(bad_row):
    with pytest.raises(ValueError):
        list(replay([event()], [bad_row], FIRST_TEST, "strict"))


def test_missing_baseline_does_not_hide_duplicate_key():
    with pytest.raises(ValueError, match="duplicate forecast key"):
        list(replay([], [reading(base=""), reading()], FIRST_TEST, "strict"))
