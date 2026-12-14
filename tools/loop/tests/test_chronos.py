import math
import sys
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from tools.forecast.chronos import REVISION, SMALL_REVISION, forecast, make_chronos


def test_forecast_keeps_hourly_gaps_and_skips_unavailable_day():
    end = date(2026, 10, 30)

    def count(loc, day, hour):
        assert end - timedelta(days=27) <= day <= end
        return 0 if loc == "01" and day == end and hour == 0 else None

    def predict(contexts, horizon):
        assert horizon == 48
        assert len(contexts) == 1 and len(contexts[0]) == 672
        assert contexts[0][-24] == 0 and math.isnan(contexts[0][-23])
        return [list(range(46)) + [-1.0, math.nan]]

    history = SimpleNamespace(count=count, first_day=date(2026, 1, 1), available_through=end)
    result = forecast(history, date(2026, 11, 1), ("01", "02"), predict)
    assert len(result) == 48
    assert result["01", 0] == 24
    assert result["01", 22] == 0 and result["01", 23] is None
    assert all(result["02", h] is None for h in range(24))
    with pytest.raises(ValueError, match="before"):
        forecast(history, end, ("01",), predict)


def test_model_version_is_checked_before_loading(tmp_path, monkeypatch):
    monkeypatch.setenv("CHRONOS_MODEL_DIR", str(tmp_path))
    with pytest.raises(ValueError, match="revision"):
        make_chronos("main")
    (tmp_path / "config.json").write_text("{}")
    with pytest.raises(ValueError, match="config.json"):
        make_chronos(REVISION)
    with pytest.raises(ValueError, match="config.json"):
        make_chronos(SMALL_REVISION)
