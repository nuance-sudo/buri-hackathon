import json
from datetime import date

import pytest

from tools.forecast.event_adjust import exposures
from tools.forecast.event_register import REGISTER, expand, hourly
from tools.forecast.event_schedule import select


def initial_rink():
    records = json.loads(REGISTER.read_text(encoding="utf-8"))
    return next(r for r in records if r["edition"] == "ecorink-2026"
                and r["fetched_at"] == "2026-12-30T09:30:00+09:00")


def test_coverage_and_receipt():
    events = expand([initial_rink()])
    assert len({e["id"] for e in events}) == 31
    assert not select(events, date(2026, 12, 30), "strict")
    assert select(events, date(2026, 12, 30), "published")
    assert not list(hourly(events, date(2027, 1, 12)))


@pytest.mark.parametrize("day,start,end", [
    ("2026-12-31", 10, 17), ("2027-01-01", 10, 17), ("2027-01-07", 10, 19),
    ("2027-01-08", 13, 19), ("2027-01-09", 10, 19), ("2027-01-11", 10, 19),
])
def test_winter_hours(day, start, end):
    target = date.fromisoformat(day)
    events = expand([initial_rink()])
    rows = list(hourly(events, target))
    assert [r["hour"] for r in rows if r["phase"] == "during"] == list(range(start, end))
    assert all(r["site"] == "17" and r["distance_m"] == 162.7 for r in rows)
    assert len(exposures(select(events, target, "strict"))) == len(rows)


def test_move_then_cancel_only_one_session():
    original = initial_rink()
    moved = dict(original, sessions={"2027-01-08": ["2027-01-12", "12:00", "14:00"]},
                 published_at="2027-01-05T10:00+09:00", fetched_at="2027-01-05T11:00+09:00")
    cancelled = dict(moved, status="cancelled", published_at="2027-01-10T10:00+09:00",
                     fetched_at="2027-01-10T11:00+09:00")
    events = expand([original, moved])
    assert not list(hourly(events, date(2027, 1, 8)))
    assert list(hourly(events, date(2027, 1, 12)))
    events = expand([cancelled, original, moved])
    assert not list(hourly(events, date(2027, 1, 12)))
    assert list(hourly(events, date(2027, 1, 9)))


@pytest.mark.parametrize("distances", [{"99": 120}, {"17": -1}, {"17": None}])
def test_bad_distance(distances):
    with pytest.raises(ValueError):
        expand([dict(initial_rink(), distance_m=distances)])
