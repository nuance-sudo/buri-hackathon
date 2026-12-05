"""Run the Stage 2 AWS Emulator loop and retain local verification evidence."""

import argparse
from contextlib import closing, suppress
from datetime import datetime, timezone
import http.client
import json
import os
from pathlib import Path
import shutil
import signal
import ssl
import subprocess
from tempfile import mkdtemp, TemporaryDirectory
import time
from urllib.parse import urlsplit


TOOLS = Path(__file__).resolve().parent
ARTIFACTS = TOOLS.parents[1] / ".artifacts" / "emulator"
BIND = "127.0.0.1"
HEALTH_PATH = "/__admin/health"
SMOKE_STEPS = ("deploy", "s3", "lambda", "gateway")
STEPS = ("version", "emulator", "health", "synth", *SMOKE_STEPS)


def exit_code(returncode):
    return 128 - returncode if returncode < 0 else returncode


def stop(process):
    if process.poll() is None:
        with suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            with suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGKILL)
    return exit_code(process.wait())


def child_env(workdir):
    env = {
        key: value for key, value in os.environ.items()
        if not key.startswith(("AWS_", "EMULATOR_", "CDK_", "XDG_"))
        and not key.lower().startswith("npm_config_")
        and not key.lower().endswith("_proxy") and key != "SSLKEYLOGFILE"
    }
    env.update(
        HOME=str(workdir),
        TMPDIR=str(workdir),
        AWS_CONFIG_FILE=os.devnull,
        AWS_SHARED_CREDENTIALS_FILE=os.devnull,
        AWS_EC2_METADATA_DISABLED="true",
        CDK_DISABLE_CLI_TELEMETRY="true",
        npm_config_offline="true",
        npm_config_update_notifier="false",
    )
    return env


class Verification:
    def __init__(self, artifact):
        self.artifact = artifact
        self.codes = dict.fromkeys(STEPS)
        self.signal = None

    def interrupt(self, signum, _frame):
        self.signal = signum

    def check_signal(self):
        if self.signal is not None:
            raise InterruptedError(f"Interrupted by {signal.Signals(self.signal).name}.")

    def start(self, step, command, env):
        self.check_signal()
        with (self.artifact / f"{step}.log").open("w", encoding="utf-8") as log:
            try:
                return subprocess.Popen(
                    command, cwd=TOOLS, env=env, stdin=subprocess.DEVNULL,
                    stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
                )
            except OSError as error:
                self.codes[step] = 127 if isinstance(error, FileNotFoundError) else 126
                print(error, file=log)
                raise

    def command(self, step, command, env, timeout):
        process = self.start(step, command, env)
        deadline = time.monotonic() + timeout
        try:
            while process.poll() is None:
                self.check_signal()
                if time.monotonic() >= deadline:
                    raise RuntimeError(f"{step} timed out after {timeout} seconds.")
                time.sleep(0.1)
        finally:
            self.codes[step] = stop(process)
        if self.codes[step]:
            raise RuntimeError(f"{step} exited with status {self.codes[step]}. See {step}.log.")

    def health(self, emulator, workdir):
        port = None
        deadline = time.monotonic() + 30
        self.codes["health"] = 1
        with (self.artifact / "health.log").open("w", encoding="utf-8") as log, (
            self.artifact / "emulator.log"
        ).open(encoding="utf-8", errors="replace") as startup:
            while time.monotonic() < deadline:
                self.check_signal()
                if emulator.poll() is not None:
                    raise RuntimeError("AWS Emulator exited before it was ready. See emulator.log.")
                if port is None:
                    while True:
                        offset = startup.tell()
                        line = startup.readline()
                        if not line.endswith("\n"):
                            startup.seek(offset)
                            break
                        try:
                            event = json.loads(line)
                        except json.JSONDecodeError:
                            continue
                        fields = event.get("fields", event) if isinstance(event, dict) else None
                        if isinstance(fields, dict) and fields.get("message") == "emulator server information":
                            endpoint = fields.get("endpoint_url", "")
                            port = urlsplit(endpoint).port
                            if not port or endpoint != f"https://{BIND}:{port}":
                                raise RuntimeError("AWS Emulator advertised an unexpected endpoint.")
                            print(f"Checking {endpoint}{HEALTH_PATH}", file=log)
                            break
                if port is not None:
                    run_dir = workdir / ".aws" / "emulator" / str(port)
                    try:
                        tls = ssl.create_default_context(cafile=str(run_dir / "ca.pem"))
                        with closing(http.client.HTTPSConnection(BIND, port, timeout=1, context=tls)) as connection:
                            connection.request("GET", HEALTH_PATH)
                            response = connection.getresponse()
                            if response.status == 200 and response.read(16).strip() == b"ok":
                                print("HTTP 200 ok (verified with this run's CA)", file=log)
                                self.codes["health"] = 0
                                return port, run_dir
                            print(f"Unexpected health response (HTTP {response.status})", file=log)
                    except (OSError, http.client.HTTPException) as error:
                        print(error, file=log)
                time.sleep(0.1)
        raise RuntimeError("Timed out waiting for verified HTTPS health. See health.log and emulator.log.")

    def verify(self, workdir):
        requested = os.environ.get("AWS_EMULATOR_BIN") or "aws-emulator"
        binary = shutil.which(requested)
        if binary is None:
            self.codes["version"] = 127
            raise RuntimeError(
                f"AWS Emulator executable not found: {requested}. "
                "Add it to PATH or set AWS_EMULATOR_BIN. See docs/aws-emulator-spike.md."
            )
        binary = str(Path(binary).absolute())
        env = child_env(workdir)
        self.command("version", [binary, "--version"], env, timeout=20)
        python = TOOLS / ".venv" / "bin" / "python"
        if not python.is_file() or not (TOOLS / "node_modules" / ".bin" / "cdk").is_file():
            raise RuntimeError("Stage 2 dependencies are missing. Run make setup-emulator.")

        output = workdir / "cdk.out"
        emulator = self.start(
            "emulator", [binary, "--bind", BIND, "--port", "0", "--auth", "on", "--telemetry", "off"], env,
        )
        try:
            port, run_dir = self.health(emulator, workdir)
            self.command("synth", ["npm", "run", "synth", "--", "--output", output], env, timeout=120)
            template = output / "ToyamaEmulatorSpike.template.json"
            for step in SMOKE_STEPS:
                self.command(
                    step, [python, "smoke.py", step, "--port", str(port), "--run-dir", run_dir,
                           "--template", template],
                    env, timeout=150,
                )
        finally:
            self.codes["emulator"] = stop(emulator)
        if self.codes["emulator"]:
            raise RuntimeError(f"AWS Emulator exited with status {self.codes['emulator']}. See emulator.log.")


def verify():
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    run = Verification(Path(mkdtemp(prefix=f"{timestamp}-", dir=ARTIFACTS)))
    print(f"AWS Emulator evidence: {run.artifact.relative_to(ARTIFACTS.parents[1])}", flush=True)
    for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(signum, run.interrupt)
    code = 1
    try:
        with TemporaryDirectory(prefix="toyama-emulator-") as directory:
            run.verify(Path(directory))
        run.check_signal()
        code = 0
        print("PASS AWS Emulator verification")
    except (OSError, RuntimeError, ValueError) as error:
        message = str(error)
        code = 128 + run.signal if run.signal is not None else 1
        (run.artifact / "harness.log").write_text(f"{message}\n", encoding="utf-8")
        print(message)
    finally:
        (run.artifact / "exit-codes.json").write_text(
            json.dumps({"harness": code, **run.codes}, indent=2) + "\n", encoding="utf-8",
        )
    return code


def logs():
    report = max(ARTIFACTS.glob("*/exit-codes.json"), default=None)
    if report is None:
        print("No AWS Emulator verification results yet. Run make verify-emulator.")
        return
    print(report.parent)
    for path in (report, *(report.parent / f"{step}.log" for step in (*STEPS, "harness"))):
        if path.is_file():
            print(f"\n[{path.name}]\n{path.read_text(encoding='utf-8', errors='replace').rstrip()}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("verify", "logs"))
    raise SystemExit(verify() if parser.parse_args().command == "verify" else logs())
