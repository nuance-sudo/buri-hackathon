"""Exercise the Emulator harness guards without AWS SDK dependencies or network I/O."""

import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import Mock, call

import pytest


EMULATOR_TOOLS = Path(__file__).resolve().parents[2] / "aws-emulator"


def load_script(name):
    spec = importlib.util.spec_from_file_location(f"emulator_test_{name}", EMULATOR_TOOLS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def harness():
    return load_script("run")


def test_child_env_removes_parent_credentials_and_proxy(harness, tmp_path, monkeypatch):
    polluted = {
        "AWS_ACCESS_KEY_ID": "parent",
        "AWS_PROFILE": "parent",
        "AWS_ROLE_ARN": "parent",
        "AWS_CA_BUNDLE": "/parent-ca",
        "AWS_ENDPOINT_URL_S3": "https://s3.amazonaws.com",
        "EMULATOR_TELEMETRY": "on",
        "HTTP_PROXY": "proxy",
        "https_proxy": "proxy",
        "ALL_PROXY": "proxy",
        "SSLKEYLOGFILE": "parent",
        "PATH": "/usr/bin",
    }
    monkeypatch.setattr(os, "environ", polluted.copy())
    child = harness.child_env(tmp_path)

    assert {key for key in child if key.startswith("AWS_")} == {
        "AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE", "AWS_EC2_METADATA_DISABLED",
    }
    assert child["AWS_CONFIG_FILE"] == child["AWS_SHARED_CREDENTIALS_FILE"] == os.devnull
    assert child["AWS_EC2_METADATA_DISABLED"] == "true"
    assert child["HOME"] == child["TMPDIR"] == str(tmp_path)
    assert child["PATH"] == polluted["PATH"]
    assert not set(child).intersection(polluted.keys() - {"PATH"})
    assert os.environ == polluted


@pytest.fixture
def session_fixture(tmp_path, monkeypatch):
    requests = Mock()
    session = Mock()
    session.client.return_value = requests
    session_factory = Mock(return_value=session)
    monkeypatch.setitem(sys.modules, "boto3", SimpleNamespace(Session=session_factory))
    monkeypatch.setitem(sys.modules, "botocore.config", SimpleNamespace(Config=dict))
    smoke = load_script("smoke")
    tls_factory = Mock()
    monkeypatch.setattr(smoke.ssl, "create_default_context", tls_factory)
    monkeypatch.setattr(os, "environ", {"AWS_ACCESS_KEY_ID": "parent", "AWS_PROFILE": "parent"})

    run_dir = tmp_path / "emulator" / "9297"
    run_dir.mkdir(parents=True)
    (run_dir / "ca.pem").touch()
    (run_dir / "emulator_credentials").write_text(
        "[default]\naws_access_key_id = EMULATOR0123456789AB\naws_secret_access_key = " + "A" * 40 + "\n",
        encoding="utf-8",
    )
    return smoke, run_dir, requests, session, session_factory, tls_factory


def test_emulator_session_uses_run_credentials_ca_and_loopback(session_fixture):
    smoke, run_dir, requests, session, session_factory, tls_factory = session_fixture
    requests.get_caller_identity.return_value = {"Account": "000000000000"}
    client, tls = smoke.emulator_session(9297, run_dir)

    session_factory.assert_called_once_with(
        aws_access_key_id="EMULATOR0123456789AB", aws_secret_access_key="A" * 40, region_name=smoke.REGION,
    )
    requests.get_caller_identity.assert_called_once_with()
    assert {key: value for key, value in os.environ.items() if key.startswith("AWS_")} == {
        "AWS_CONFIG_FILE": os.devnull,
        "AWS_SHARED_CREDENTIALS_FILE": os.devnull,
        "AWS_EC2_METADATA_DISABLED": "true",
    }
    ca = str(run_dir / "ca.pem")
    tls_factory.assert_called_once_with(cafile=ca)
    assert tls is tls_factory.return_value
    assert client("s3") is requests
    assert [c.args for c in session.client.call_args_list] == [("sts",), ("s3",)]
    for client_call in session.client.call_args_list:
        assert client_call.kwargs["endpoint_url"] == "https://127.0.0.1:9297"
        assert client_call.kwargs["verify"] == ca
        assert client_call.kwargs["config"]["proxies"] == {}
        assert client_call.kwargs["config"]["inject_host_prefix"] is False
    assert len(requests.meta.events.register.call_args_list) == 2
    for hook in requests.meta.events.register.call_args_list:
        event, validate_destination = hook.args
        assert event == "before-send.*.*"
        validate_destination(SimpleNamespace(url="https://127.0.0.1:9297/fixture?versionId=v1"))
        for url in (
            "https://s3.amazonaws.com/fixture", "http://127.0.0.1:9297/fixture",
            "https://127.0.0.1:9298/fixture", "https://127.0.0.1:9297@example.com/fixture",
        ):
            with pytest.raises(RuntimeError, match="Blocked an SDK request"):
                validate_destination(SimpleNamespace(url=url))


@pytest.mark.parametrize("outside_account", [False, True])
def test_session_rejects_missing_ca_or_unexpected_account(session_fixture, outside_account):
    smoke, run_dir, requests, session, session_factory, tls_factory = session_fixture
    if outside_account:
        requests.get_caller_identity.return_value = {"Account": "123456789012"}
        message = "Unexpected AWS account"
    else:
        (run_dir / "ca.pem").unlink()
        message = "select its current run directory"
    with pytest.raises(SystemExit, match=message):
        smoke.emulator_session(9297, run_dir)
    tls_factory.assert_not_called()
    if outside_account:
        requests.get_caller_identity.assert_called_once_with()
        assert [c.args for c in session.client.call_args_list] == [("sts",)]
    else:
        session_factory.assert_not_called()


def test_health_rejects_advertised_external_host(harness, tmp_path, monkeypatch):
    startup = {"fields": {"message": "emulator server information", "endpoint_url": "https://example.com:9297"}}
    (tmp_path / "emulator.log").write_text(json.dumps(startup) + "\n", encoding="utf-8")
    connection = Mock()
    monkeypatch.setattr(harness.http.client, "HTTPSConnection", connection)
    emulator = Mock()
    emulator.poll.return_value = None
    with pytest.raises(RuntimeError, match="unexpected endpoint"):
        harness.Verification(tmp_path).health(emulator, tmp_path)
    connection.assert_not_called()


@pytest.mark.parametrize("timed_out", [False, True])
def test_stop_terminates_process_group_and_kills_on_timeout(harness, monkeypatch, timed_out):
    process = Mock(pid=314)
    process.poll.return_value = None
    process.wait.side_effect = (
        [subprocess.TimeoutExpired("aws-emulator", 5), -signal.SIGKILL]
        if timed_out else [-signal.SIGTERM, -signal.SIGTERM]
    )
    kill_group = Mock()
    monkeypatch.setattr(harness.os, "killpg", kill_group)

    assert harness.stop(process) == 128 + (signal.SIGKILL if timed_out else signal.SIGTERM)
    expected_signals = [call(314, signal.SIGTERM)]
    if timed_out:
        expected_signals.append(call(314, signal.SIGKILL))
    assert kill_group.call_args_list == expected_signals
    assert process.wait.call_args_list == [call(timeout=5), call()]


def test_verification_stops_emulator_when_health_check_fails(harness, tmp_path, monkeypatch):
    python = tmp_path / ".venv" / "bin" / "python"
    cdk = tmp_path / "node_modules" / ".bin" / "cdk"
    for dependency in (python, cdk):
        dependency.parent.mkdir(parents=True)
        dependency.touch()
    monkeypatch.setattr(harness, "TOOLS", tmp_path)
    monkeypatch.setattr(harness, "CDK", tmp_path)
    monkeypatch.setattr(harness.shutil, "which", lambda _: "/fake/aws-emulator")
    stop = Mock(return_value=0)
    monkeypatch.setattr(harness, "stop", stop)
    run = harness.Verification(tmp_path)
    monkeypatch.setattr(run, "command", Mock())
    monkeypatch.setattr(run, "start", Mock())
    monkeypatch.setattr(run, "health", Mock(side_effect=RuntimeError("test health failure")))

    with pytest.raises(RuntimeError, match="test health failure"):
        run.verify(tmp_path)

    assert run.start.call_args.args[:2] == (
        "emulator", ["/fake/aws-emulator", "--bind", "127.0.0.1", "--port", "0",
                     "--auth", "on", "--telemetry", "off"],
    )
    stop.assert_called_once_with(run.start.return_value)
    assert run.codes["emulator"] == 0


@pytest.mark.parametrize("failure", [None, RuntimeError("test failed"), InterruptedError("test interrupted")])
def test_verify_removes_temporary_credentials_and_keeps_evidence(harness, tmp_path, monkeypatch, failure):
    called = []

    def verify(_run, workdir):
        called.append(workdir)
        (workdir / "emulator_credentials").touch()
        (workdir / "ca.pem").touch()
        if failure is not None:
            raise failure

    monkeypatch.setattr(harness, "ARTIFACTS", tmp_path / ".artifacts" / "emulator")
    monkeypatch.setattr(harness.Verification, "verify", verify)
    monkeypatch.setattr(harness.signal, "signal", Mock())
    assert harness.verify() == int(failure is not None)
    assert len(called) == 1 and not called[0].exists()
    evidence, = harness.ARTIFACTS.glob("*/exit-codes.json")
    assert json.loads(evidence.read_text(encoding="utf-8"))["harness"] == int(failure is not None)
