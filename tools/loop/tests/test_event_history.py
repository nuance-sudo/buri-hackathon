import json
from datetime import date

import pytest

from tools.forecast import event_history

TARGET = date(2026, 5, 10)
KEYS = {"series_id": "s", "venue_id": "v", "metric": "attendance"}


def event(**extra):
    row = {"id": "e1", "date": "2026-05-10", "start": "10:00", "end": "12:00",
           "sites": ["c1"], "status": "scheduled", "published_at": "2026-04-01T00:00:00+09:00",
           "fetched_at": "2026-04-01T01:00:00+09:00", "source": "https://x.test/e"}
    row.update(KEYS)
    row.update(extra)
    return row


def hist(**extra):
    row = {"id": "h1", "name": "n", "date": "2025-05-11", "value": 100,
           "source": "https://x.test/h", "published_at": "2025-06-01T00:00:00+09:00",
           "fetched_at": "2025-06-01T01:00:00+09:00"}
    row.update(KEYS)
    row.update(extra)
    return row


def run(calendar, history):
    return event_history.lookup(calendar, history, TARGET)


def test_match_and_zero():
    out = run([event()], [hist(value=0)])
    assert out[0]["status"] == "matched" and out[0]["reference_value"] == 0


def test_latest_version_and_deadline():
    old = hist(value=1)
    new = hist(value=2, published_at="2026-05-01T00:00:00+09:00",
               fetched_at="2026-05-01T01:00:00+09:00")
    late = hist(value=3, published_at="2026-05-09T21:00:01+09:00",
                fetched_at="2026-05-09T22:00:00+09:00")
    assert run([event()], [old, new, late])[0]["reference_value"] == 2
    late_fetch = hist(value=4, published_at="2026-05-02T00:00:00+09:00",
                      fetched_at="2026-05-09T22:00:00+09:00")
    assert run([event()], [old, new, late_fetch])[0]["reference_value"] == 2


def test_version_can_change_venue_and_unpublished_excluded():
    moved = hist(venue_id="other", published_at="2026-01-01T00:00:00+09:00",
                 fetched_at="2026-01-01T01:00:00+09:00")
    assert run([event()], [hist(), moved])[0]["status"] == "no_match"
    assert run([event()], [hist(published_at=None)])[0]["status"] == "no_match"


def test_cancelled_and_other_year_and_unit():
    assert run([event(status="cancelled")], [hist()]) == []
    assert run([event()], [hist(date="2024-05-10")])[0]["status"] == "no_match"
    assert run([event()], [hist(metric="visits")])[0]["status"] == "no_match"


def test_duplicates_ambiguous_and_missing_key():
    out = run([event()], [hist(), hist(id="h2", value=5)])
    assert out[0]["status"] == "ambiguous" and out[0]["reference_value"] is None
    assert len(out[0]["matches"]) == 2
    bare = event()
    del bare["venue_id"]
    out = run([bare], [hist()])
    assert out[0]["status"] == "missing_key" and out[0]["reference_value"] is None


def test_invalid_and_conflicting_rejected():
    for bad in (hist(value=True), hist(value=-1), hist(metric="x"), hist(source="ftp://a"),
                hist(date="2025-5-1")):
        with pytest.raises(ValueError):
            run([event()], [bad])
    with pytest.raises(ValueError):
        run([event()], [hist(), hist(value=9)])


def test_cli(tmp_path, capsys):
    cal, his = tmp_path / "c.json", tmp_path / "h.json"
    cal.write_text(json.dumps([event()]))
    his.write_text(json.dumps([hist()]))
    assert event_history.main([str(cal), str(his), "--target", "2026-05-10"]) == 0
    assert json.loads(capsys.readouterr().out)[0]["reference_value"] == 100


def test_period_totals_are_not_daily_results():
    festival = hist(duration_days=3)
    assert run([event()], [festival])[0]["status"] == "no_match"
    result = run([event(duration_days=3)], [festival])[0]
    assert result["duration_days"] == 3 and result["reference_value"] == 100
    with pytest.raises(ValueError):
        run([event()], [hist(duration_days=0)])
    with pytest.raises(ValueError):
        run([event()], [hist(duration_days=3, published_at="2025-05-12T12:00:00+09:00")])


def test_year_series_cutoff_and_repeat_receipts():
    at_cutoff = hist(fetched_at="2026-05-09T12:00:00+00:00", value=42)
    assert run([event()], [hist(), at_cutoff, at_cutoff])[0]["reference_value"] == 42
    assert run([event(series_id="different")], [hist()])[0]["status"] == "no_match"
    assert run([event()], [hist(date="2026-01-01", published_at="2026-01-02T12:00:00+09:00",
                                fetched_at="2026-01-02T12:00:00+09:00")])[0]["status"] == "no_match"
    assert run([event(fetched_at="2026-05-09T21:00:01+09:00")], [hist()]) == []
