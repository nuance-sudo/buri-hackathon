import csv
import io
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from tools.forecast import event_hours

DAY = "2026-01-10"


def ev(event_id="a", start="10:00", end="11:00", sites=("07",), status="scheduled",
       published="2026-01-01T00:00:00+09:00", fetched="2026-01-01T01:00:00+09:00"):
    return {
        "id": event_id, "date": DAY, "start": start, "end": end, "sites": list(sites),
        "status": status, "published_at": published, "fetched_at": fetched,
        "source": "https://example.com/e",
    }


def run(tmp_path, capsys, events, *locations):
    path = tmp_path / "calendar.json"
    path.write_text(json.dumps(events))
    code = event_hours.main([str(path), DAY, *locations])
    out = capsys.readouterr()
    return code, list(csv.reader(io.StringIO(out.out))), out.err


def phases(rows, location="07"):
    return {int(r[2]): (r[4], r[5]) for r in rows[1:] if r[1] == location and r[4]}


def test_layout_and_missing(tmp_path, capsys):
    code, rows, _ = run(tmp_path, capsys, [ev()], "07", "06")
    assert code == 0
    assert rows[0] == ["date", "location_id", "hour", "as_of", "event_id", "phase"]
    assert len(rows) == 1 + 48
    assert [r[1] for r in rows[1:]] == ["07"] * 24 + ["06"] * 24
    assert phases(rows) == {8: ("a", "before"), 9: ("a", "before"),
                            10: ("a", "during"), 11: ("a", "after"), 12: ("a", "after")}
    assert all(r[4] == "" and r[5] == "" for r in rows[1:] if r[1] == "06")
    assert {r[3] for r in rows[1:]} == {"2026-01-09T21:00:00+09:00"}


def test_version_switch_and_postponement(tmp_path, capsys):
    later = ev(start="14:00", end="15:00", published="2026-01-02T00:00:00+09:00",
               fetched="2026-01-02T01:00:00+09:00")
    _, rows, _ = run(tmp_path, capsys, [later, ev()], "07")
    assert phases(rows)[14] == ("a", "during")
    assert 10 not in phases(rows)
    later["date"] = "2026-01-11"
    code, rows, _ = run(tmp_path, capsys, [ev(), later], "07")
    assert code == 0 and phases(rows) == {}


def test_cancelled_latest(tmp_path, capsys):
    cancel = ev(status="cancelled", published="2026-01-02T00:00:00+09:00",
                fetched="2026-01-02T01:00:00+09:00")
    _, rows, _ = run(tmp_path, capsys, [ev(), cancel], "07")
    assert phases(rows) == {}


def test_future_fetch_and_unknown_publication_excluded(tmp_path, capsys):
    future = ev("f", fetched="2026-01-09T21:00:01+09:00", published="2026-01-01T00:00:00+09:00")
    unknown = ev("u", published=None)
    _, rows, _ = run(tmp_path, capsys, [future, unknown], "07")
    assert phases(rows) == {}


def test_duplicate_events_separate_rows_sorted(tmp_path, capsys):
    _, rows, _ = run(tmp_path, capsys, [ev("b"), ev("a")], "07")
    during = [r for r in rows[1:] if r[2] == "10"]
    assert [(r[4], r[5]) for r in during] == [("a", "during"), ("b", "during")]


def test_duplicate_location_rejected(tmp_path, capsys):
    code, rows, err = run(tmp_path, capsys, [ev()], "07", "07")
    assert code == 1 and rows == [] and "Duplicate" in err


def test_invalid_calendar_rejected(tmp_path, capsys):
    path = tmp_path / "c.json"
    path.write_text("{}")
    assert event_hours.main([str(path), DAY, "07"]) == 1
    assert "JSON array" in capsys.readouterr().err
