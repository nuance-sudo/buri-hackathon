import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from tools.forecast.chronos import SMALL_REVISION
from tools.forecast.event_comparison import compare


@pytest.fixture
def issue():
    return dict(day="2026-11-02", revision=SMALL_REVISION, cutoff="2026-11-01T21:10:00+09:00",
                forecast_sha256="a" * 64, annual_sites=["14"], contexts={},
                base={site: [0, None] + [20] * 22 for site in ("06", "07", "14")})


@pytest.fixture
def event():
    return dict(id="market", date="2026-11-02", start="10:30", end="14:00",
                sites=["06", "07", "14"], status="scheduled", source="https://example.test/event",
                prepared_at="2026-11-01T21:00:00+09:00", steering_reason="first",
                site_prompts={"07": "In the passage.", "14": "Outside."},
                published_at="2026-11-01T17:00:00+09:00", fetched_at="2026-11-01T21:00:00+09:00")


@pytest.mark.parametrize("reason", ["first", "no_comparable_history"])
def test_only_explicit_site_prompts_without_annual_offsets_are_compared(issue, event, reason):
    def infer(day, contexts, requests):
        assert list(requests) == ["07"]
        assert requests["07"]["hours"] == [10, 11, 12, 13]
        return {"07": [25] * 24}, {"07": [-1] + [30] * 23}
    result = compare(issue, [dict(event, steering_reason=reason)], infer)
    assert result["skipped"] == {"14": "annual", "06": "unknown"}
    row = result["comparisons"]["07"]
    assert row["control"] == [25, None] + [25] * 22
    assert row["comparison"] == [0, None] + [30] * 22
    assert row["base"] == issue["base"]["07"] == [0, None] + [20] * 22


@pytest.mark.parametrize("changes", [
    {"fetched_at": "2026-11-01T21:00:01+09:00"}, {"published_at": None},
    {"steering_reason": "unknown"}, {"prepared_at": None}, {"prepared_at": "2026-11-01T21:00:01+09:00"},
    {"end": None}, {"site_prompts": {}},
])
def test_unknown_or_late_data_never_loads_models(issue, event, changes):
    assert compare(issue, [dict(event, **changes)], pytest.fail)["comparisons"] == {}


def test_earlier_issue_cancellation_overlap_and_missing(issue, event):
    issue["cutoff"] = "2026-11-01T20:00:00+09:00"
    assert not compare(issue, [event], pytest.fail)["comparisons"]
    event["prepared_at"] = event["fetched_at"] = "2026-11-01T18:00:00+09:00"
    cancel = dict(event, status="cancelled", published_at="2026-11-01T19:00:00+09:00",
                  fetched_at="2026-11-01T19:10:00+09:00")
    assert not compare(issue, [cancel, event], pytest.fail)["comparisons"]
    assert compare(issue, [event, dict(event, id="other")], pytest.fail)["skipped"]["07"] == "multiple_events"
    issue["base"]["07"] = [None] * 24
    assert compare(issue, [event], pytest.fail)["skipped"]["07"] == "missing"


def test_nonfinite_output_rejected(issue, event):
    with pytest.raises(ValueError, match="Invalid comparison forecast"):
        compare(issue, [event], lambda *_: ({"07": [20] * 24}, {"07": [float("nan")] * 24}))
