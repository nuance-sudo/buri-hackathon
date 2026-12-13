import json
import sys
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from tools.gpu_lambda import app


@pytest.mark.parametrize("event", [None, {}, {"action": "predict"}, {"action": "smoke", "data": "ignore"}])
def test_only_fixed_smoke_request_is_allowed(event, monkeypatch):
    monkeypatch.setattr(app, "_load_models", lambda: pytest.fail("Unexpected model load"))
    with pytest.raises(ValueError, match="action"):
        app.handler(event, None)


def test_missing_gpu_fails_before_loading_models(monkeypatch):
    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(
        cuda=SimpleNamespace(is_available=lambda: False),
    ))
    monkeypatch.setenv("HF_HUB_OFFLINE", "0")
    with pytest.raises(RuntimeError, match="CUDA is required"):
        app._load_models()
    assert app.os.environ["HF_HUB_OFFLINE"] == "1"


class ForecastOutput:
    shape = (1, 3, 24)

    def __getitem__(self, index):
        assert index == (0, 1, slice(None, 3))
        return SimpleNamespace(tolist=lambda: [4.0, 5.0, 6.0])


@pytest.fixture
def stub_models(monkeypatch):
    cuda = SimpleNamespace(
        synchronize=lambda: None,
        reset_peak_memory_stats=lambda: None,
        get_device_name=lambda: "test-GPU",
        get_device_properties=lambda device: SimpleNamespace(total_memory=12 * 2**30),
        max_memory_allocated=lambda: 4 * 2**20,
        max_memory_reserved=lambda: 6 * 2**20,
    )
    tensor = SimpleNamespace(unsqueeze=lambda dimension: "two series")
    torch = SimpleNamespace(
        cuda=cuda,
        tensor=lambda values, dtype: tensor,
        float32="float32",
        inference_mode=nullcontext,
        isfinite=lambda output: SimpleNamespace(all=lambda: SimpleNamespace(item=lambda: True)),
    )

    def predict(x, *, prediction_length, **options):
        assert x == "two series"
        assert prediction_length == 24
        return [ForecastOutput(), ForecastOutput()]

    def ask(state, questions):
        assert "屋内競技場" in state
        assert list(questions) == ["setting", "format"]
        return SimpleNamespace(answers={
            "setting": SimpleNamespace(choice="indoor", confidence=0.97),
            "format": SimpleNamespace(choice="seated", confidence=0.94),
        })

    chronos = SimpleNamespace(quantiles=[0.1, 0.5, 0.9], predict=predict)
    decider = SimpleNamespace(ask=ask)
    monkeypatch.setattr(app, "_load_models", lambda: (torch, chronos, decider, app.QUESTIONS))
    return torch, chronos


def test_smoke_response_is_json_and_reports_both_models(stub_models):
    response = app.handler({"action": "smoke"}, None)
    json.dumps(response, allow_nan=False)
    assert response["gpu"] == "test-GPU"
    assert response["chronos"]["forecast_shape"] == [2, 1, 3, 24]
    assert response["chronos"]["finite"]
    assert response["chronos"]["median_first_three"] == [[4.0, 5.0, 6.0]] * 2
    assert response["decider"]["classifications"]["format"] == {
        "choice": "seated", "confidence": 0.94,
    }
    assert response["memory_mib"]["total"] == 12288


def test_bad_forecast_fails_smoke(stub_models):
    torch, chronos = stub_models
    torch.isfinite = lambda output: SimpleNamespace(all=lambda: SimpleNamespace(item=lambda: False))
    with pytest.raises(RuntimeError, match="non-finite"):
        app.handler({"action": "smoke"}, None)
    chronos.predict = lambda *args, **kwargs: []
    with pytest.raises(RuntimeError, match="unexpected forecast shape"):
        app.handler({"action": "smoke"}, None)
