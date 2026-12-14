import io
import json
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
import subprocess
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from tools.daily_lambda import app
from tools.forecast import event_decisions as api

ANSWERS = [
    {"type": "choice", "name": "format", "choice": "unknown"},
    {"type": "choice", "name": "setting", "choice": "indoor"},
]


@pytest.mark.parametrize("secret", ["synthetic", '"synthetic"', '{"OPENAI_API_KEY":" synthetic "}'])
def test_reads_only_the_configured_secret(monkeypatch, secret):
    def read(*, SecretId):
        assert SecretId == "configured"
        return {"SecretString": secret}

    def client(service, config):
        assert service == "secretsmanager"
        return SimpleNamespace(get_secret_value=read)

    monkeypatch.setitem(sys.modules, "boto3", SimpleNamespace(client=client))
    monkeypatch.setitem(sys.modules, "botocore.config", SimpleNamespace(Config=lambda **kwargs: kwargs))
    assert api.read_api_key("configured") == "synthetic"


def mock_response(monkeypatch, answers):
    def open_request(request, timeout):
        assert request.full_url == "https://api.openai.com/v1/decisions"
        assert request.get_header("Authorization") == "Bearer synthetic"
        assert request.method == "POST" and timeout <= 10
        assert json.loads(request.data) == api.decision_request("公開告知")
        return io.BytesIO(json.dumps({"answers": answers}).encode())

    def opener(handler):
        assert isinstance(handler, api.NoRedirect)
        return SimpleNamespace(open=open_request)

    monkeypatch.setattr(api, "build_opener", opener)


def test_pair_sends_only_excerpts_and_returns_only_provenance_and_labels(monkeypatch):
    mock_response(monkeypatch, ANSWERS)
    monkeypatch.setattr(api, "read_api_key", lambda arn: "synthetic")
    monkeypatch.setattr(api, "fetch", lambda: {
        name: {"state": "公開告知", "source": url, "fetched": "2027-01-07T12:10:00Z", "sha256": "a" * 64}
        for name, (_, url) in api.SOURCES.items()
    })
    result = api.classify_pair("arn")
    assert result["model"] == "gpt-6-luna"
    assert result["labels"] == {k: {"format": "unknown", "setting": "indoor"} for k in api.SOURCES}
    assert all(set(item) == {"source", "fetched", "sha256"} for item in result["sources"].values())
    assert "synthetic" not in str(result) and "公開告知" not in str(result)


@pytest.mark.parametrize("answers", [
    [], ANSWERS[:1], [ANSWERS[0]] * 2, [ANSWERS[0], {"type": "refusal", "name": "setting"}],
    [ANSWERS[0], {**ANSWERS[1], "choice": "other"}],
])
def test_rejects_partial_invalid_or_refused_answers(monkeypatch, answers):
    mock_response(monkeypatch, answers)
    with pytest.raises(ValueError):
        api.classify("公開告知", "synthetic")


def test_missing_notice_skips_secret_and_smoke_hides_errors(monkeypatch, capsys):
    monkeypatch.setattr(api, "fetch", lambda: {name: {} for name in api.SOURCES})
    monkeypatch.setattr(api, "read_api_key", lambda arn: pytest.fail("unexpected lookup"))
    with pytest.raises(ValueError, match="Missing"):
        api.classify_pair("arn")
    monkeypatch.setenv("OPENAI_SECRET_ARN", "configured")
    monkeypatch.setattr(api, "read_api_key", lambda arn: "synthetic")

    def fail(*args):
        raise OSError("synthetic")

    monkeypatch.setattr(api, "classify", fail)
    assert app.handler({"action": "event-smoke"}, None) == {"status": "classification_failed", "http_status": None}
    assert not capsys.readouterr().out


@pytest.mark.parametrize("event", [
    {"action": "event-smoke", "input": "unexpected"},
    {"action": "gpu-input"}, {"action": "gpu-save", "meta": {}, "output": {}}, {"action": "gpu-status"},
])
def test_rejects_arbitrary_input_and_legacy_gpu_actions(event):
    with pytest.raises(ValueError, match="Unexpected"):
        app.handler(event, None)


def test_classification_is_bounded_and_optional(monkeypatch, tmp_path, capsys):
    monkeypatch.setenv("OPENAI_SECRET_ARN", "configured")
    monkeypatch.setattr(app, "datetime", SimpleNamespace(now=lambda tz: datetime(2027, 1, 7, 21, 10)))
    calls = []

    def fake(args, **kwargs):
        calls.append(args)
        if args[-1] == "event-check":
            return '"2027-01-08"'
        if args[-1] == "tools.forecast.event_decisions":
            raise subprocess.TimeoutExpired("synthetic", 40)
        assert "OPENAI_SECRET_ARN" not in kwargs["env"]
        assert json.loads(kwargs["input"]) is None
        return '{"errors":[]}'

    monkeypatch.setattr(app.subprocess, "check_output", fake)
    for mode in ["offline", "smoke"]:
        assert app.run_node(tmp_path, "2027-01-09", mode) == {"errors": []}
    assert len(calls) == 2
    assert app.run_node(tmp_path, "2027-01-09", "scheduled") == {"errors": []}
    assert len(calls) == 5
    assert "synthetic" not in capsys.readouterr().out


@pytest.mark.parametrize("code", ["invalid_api_key", "not-safe-to-print"])
def test_auth_diagnostics_never_include_response_text(code):
    body = json.dumps({"error": {"code": code, "message": "not-safe-to-print"}})
    error = api.HTTPError("https://example.invalid", 401, "not-safe-to-print", {}, io.BytesIO(body.encode()))
    status = api.failure_status(error)
    assert status["http_status"] == 401
    assert "not-safe-to-print" not in str(status)
    assert ("reason" in status) == (code == "invalid_api_key")
