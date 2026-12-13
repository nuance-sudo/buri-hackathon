import sys
from datetime import date
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from tools.forecast.event_schedule import select, slots


TARGET = date(2026, 11, 21)


def record(**fields):
    return {
        "id": "festival-2026-11-21",
        "date": str(TARGET),
        "start": "10:30",
        "end": "15:30",
        "sites": ["07", "18"],
        "status": "scheduled",
        "published_at": "2026-11-20T10:00:00+09:00",
        "fetched_at": "2026-11-20T20:00:00+09:00",
        "source": "https://example.test/festival",
        **fields,
    }


def test_receipt_cutoff_in_jst_includes_boundary_and_preserves_metadata():
    earlier = record()
    at_cutoff = record(fetched_at="2026-11-20T12:00:00Z", start="12:00", size=200)
    later = record(fetched_at="2026-11-20T12:00:01Z", start="13:00")
    assert select([later, at_cutoff, earlier], TARGET, "strict") == [at_cutoff]


def test_archived_known_publication_and_late_announcement():
    archived = record(published_at="2026-11-20T12:00:00Z", fetched_at="2026-12-01T00:00:00Z")
    late = record(id="late", published_at="2026-11-20T12:00:01Z", fetched_at="2026-12-01T00:00:00Z")
    assert select([archived, late], TARGET, "strict") == []
    assert select([archived, late], TARGET, "published") == [archived]
    assert select([archived, late], TARGET, "exploratory") == [archived]


@pytest.mark.parametrize("update", [{"date": "2026-11-22"}, {"status": "cancelled", "sites": []}])
def test_resolve_versions_before_filtering_target_day(update):
    first = record()
    revised = record(published_at="2026-11-20T20:30:00+09:00",
                     fetched_at="2026-11-20T20:31:00+09:00", **update)
    late = record(published_at="2026-11-20T21:01:00+09:00",
                  fetched_at="2026-11-21T02:00:00+09:00", **update)
    for mode in ("strict", "published", "exploratory"):
        assert select([first, revised], TARGET, mode) == []
        assert select([late, first], TARGET, mode) == [first]


def test_undated_exploratory_is_limited_to_single_schedule():
    unknown = record(published_at=None)
    same = record(published_at=None, fetched_at="2026-11-23T21:00:00+09:00")
    conflict = record(published_at=None, fetched_at="2026-11-23T21:00:00+09:00", start="12:00")
    late = record(published_at="2026-11-21T09:00:00+09:00", fetched_at="2026-11-23T21:00:00+09:00")
    for mode in ("strict", "published"):
        assert select([unknown], TARGET, mode) == []
    assert select([same, unknown], TARGET, "exploratory") == [unknown]
    assert select([unknown, conflict], TARGET, "exploratory") == []
    assert select([unknown, late], TARGET, "exploratory") == []


def test_duplicate_receipt_and_conflicting_versions():
    event = record()
    assert select([event, event.copy()], TARGET, "strict") == [event]
    with pytest.raises(ValueError, match="Conflicting event versions"):
        select([event, record(start="11:00")], TARGET, "strict")
    with pytest.raises(ValueError, match="Conflicting event versions"):
        select([event, record(fetched_at="2026-11-23T21:00:00+09:00", start="11:00")],
               TARGET, "published")


@pytest.mark.parametrize("fields, message", [
    ({"date": "20261121"}, "YYYY-MM-DD"),
    ({"start": "24:00"}, "HH:MM"),
    ({"end": "10:30"}, "end must follow"),
    ({"sites": ["07", "07"]}, "distinct"),
    ({"fetched_at": None}, "ISO datetime"),
    ({"published_at": "2026-11-20T10:00:00"}, "with an offset"),
    ({"published_at": "2026-11-21T10:00:00+09:00"}, "follow its receipt"),
    ({"source": "example.test/festival"}, "requires an HTTP"),
])
def test_rejects_invalid_records(fields, message):
    with pytest.raises(ValueError, match=message):
        select([record(**fields)], TARGET, "strict")


def test_fractional_windows_and_whole_hour_end():
    phases = [(hour, phase) for _, hour, phase in slots(record(sites=["07"], end="13:00"))]
    assert phases == [(8, "before"), (9, "before"),
                      (10, "during"), (11, "during"), (12, "during"),
                      (13, "after"), (14, "after")]
    assert ("18", 15, "during") in list(slots(record()))


def test_midnight_clipping_start_only_and_cancellation():
    assert list(slots(record(start="00:45", end=None, sites=["07"]))) == [("07", 0, "during")]
    assert list(slots(record(start="23:30", end="24:00", sites=["07"]))) == [
        ("07", 21, "before"), ("07", 22, "before"), ("07", 23, "during"),
    ]
    assert list(slots(record(start="11:30", end=None, sites=["07"]))) == [
        ("07", 9, "before"), ("07", 10, "before"), ("07", 11, "during"),
    ]
    assert list(slots(record(status="cancelled"))) == []
