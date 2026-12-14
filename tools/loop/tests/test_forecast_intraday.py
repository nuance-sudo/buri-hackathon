import io
import json
import math
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from tools.forecast import intraday


def test_cli_results_preserve_missing_hours_and_zero(monkeypatch, capsys):
    request = {
        "contexts": {"01": [0, None, 42], "02": [None, None, None], "03": [11, 12, 13]},
        "horizon": 2,
    }
    metadata = {"model": "amazon/chronos-3-small", "revision": intraday.SMALL_REVISION}

    def predict(contexts, horizon):
        assert horizon == 2 and len(contexts) == 2
        assert math.isnan(contexts[0][1])
        assert contexts[0][::2] == [0, 42]
        assert contexts[1] == [11, 12, 13]
        return [[-1.0, 5.0], [20.0, 21.0]]

    def load(revision):
        assert revision == intraday.SMALL_REVISION
        return predict, metadata

    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(request)))
    monkeypatch.setattr(intraday, "load_chronos_medians", load)
    assert intraday.main([]) == 0
    capture = capsys.readouterr()
    assert capture.err == ""
    assert json.loads(capture.out) == {
        "metadata": metadata,
        "predictions": {"01": [0.0, 5.0], "02": [None, None], "03": [20.0, 21.0]},
    }


def test_context_with_only_missing_hours_skips_prediction():
    def predict(*_):
        pytest.fail("All-missing contexts must skip prediction")

    assert intraday.predict_contexts({"01": [None]}, 1, predict) == {"01": [None]}


def test_day_ahead_needs_two_full_days():
    assert intraday.parse_request({"contexts": {"01": [10]}, "horizon": 48}) == ({"01": [10]}, 48)


@pytest.mark.parametrize("horizon", [0, 25, 47, 49, True, 2.0, "2"])
def test_invalid_horizon(horizon):
    with pytest.raises(ValueError, match="horizon"):
        intraday.parse_request({"contexts": {"01": [3]}, "horizon": horizon})


@pytest.mark.parametrize("contexts", [
    {},
    {"01": []},
    {"01": [1], "02": [1, 2]},
    {"01": [True]},
    {"01": [-2]},
    {"01": [float("nan")]},
    {"01": [float("inf")]},
    {"01": ["3"]},
])
def test_invalid_contexts(contexts):
    with pytest.raises(ValueError):
        intraday.parse_request({"contexts": contexts, "horizon": 2})


@pytest.mark.parametrize("forecast", [[], [[1]], [[float("nan"), 1]], [[True, 1]]])
def test_invalid_model_output(forecast):
    with pytest.raises(ValueError, match="Chronos forecast"):
        intraday.predict_contexts({"01": [1]}, 2, lambda *_: forecast)
