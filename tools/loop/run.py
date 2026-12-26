"""Local fixture lifecycle and repeatable verification. No cloud clients."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
from tempfile import TemporaryDirectory, mkdtemp
import threading
import time
import traceback
from urllib.parse import urlsplit
from urllib.request import Request

from server import HERE, FixtureServer, opener, seed

ROOT = HERE.parents[1]
STATE = ROOT / ".loop-state"
ARTIFACTS = ROOT / ".artifacts/loop"


def control(method="GET"):
    port = int((STATE / "port").read_text())
    token = (STATE / "shutdown-token").read_text()
    route = "control" if method == "GET" else "shutdown"
    request = Request(
        f"http://127.0.0.1:{port}/__loop/{route}",
        method=method,
        headers={"X-Loop-Token": token},
    )
    with opener().open(request, timeout=1) as response:
        if response.status != 200:
            raise RuntimeError(f"{route}: HTTP {response.status}")
    return port


def running():
    try:
        return control()
    except (OSError, ValueError):
        return None


def up():
    port = running()
    if port is not None:
        print(f"Fixture service already running: http://127.0.0.1:{port}")
        return
    STATE.mkdir(exist_ok=True)
    (STATE / "port").unlink(missing_ok=True)
    (STATE / "shutdown-token").write_text(secrets.token_hex(24), encoding="utf-8")
    port = int(os.environ.get("LOOP_PORT", "4173"))
    with (STATE / "service.log").open("ab") as log:
        process = subprocess.Popen(
            [sys.executable, "-u", str(HERE / "server.py"), str(STATE), str(port)],
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
    for _ in range(50):
        ready_port = running()
        if ready_port is not None:
            print(f"Fixture service: http://127.0.0.1:{ready_port}")
            return
        if process.poll() is not None:
            break
        time.sleep(0.1)
    if process.poll() is None:
        process.terminate()
        process.wait(timeout=5)
    raise RuntimeError("Fixture service failed to start. See make logs.")


def down():
    if running() is not None:
        control("POST")
        for _ in range(30):
            if running() is None:
                break
            time.sleep(0.1)
        else:
            raise RuntimeError("Fixture service did not stop. See make logs.")
    (STATE / "port").unlink(missing_ok=True)
    (STATE / "shutdown-token").unlink(missing_ok=True)
    print("Fixture service stopped.")


def run_step(name, command, artifact, env, cwd=HERE):
    try:
        result = subprocess.run(
            command, cwd=cwd, env=env, stdout=subprocess.PIPE,
            # The map tests run serially on the CPU renderer. Keep the per-test limits.
            stderr=subprocess.STDOUT, timeout=540 if name == "playwright" else 180, check=False,
        )
        code, output = result.returncode, result.stdout
    except subprocess.TimeoutExpired as exc:
        code, output = 124, (exc.output or b"") + b"\nStep timed out.\n"
    except OSError as exc:
        code, output = 127, (str(exc) + "\n").encode()
    (artifact / f"{name}.log").write_bytes(output)
    print(f"\n== {name} (exit {code}) ==\n{output.decode(errors='replace')}", flush=True)
    return code


@contextmanager
def analytics_server(artifact, fixture, env, codes):
    log_path = artifact / "api-server.log"
    codes["api-server"] = 1
    with log_path.open("w", encoding="utf-8") as log:
        process = subprocess.Popen(
            ["node", "dist/api/local-server.js", "--port", "0", "--source", str(fixture),
             "--web", str(ROOT / "apps/web/dist"), "--extensions", str(ROOT / "data/fixtures/synthetic/lakehouse-extensions")],
            cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
        )
        try:
            for _ in range(100):
                with log_path.open(encoding="utf-8") as startup:
                    address = startup.readline().strip()
                if re.fullmatch(r"http://127\.0\.0\.1:[0-9]+", address) and urlsplit(address).port:
                    break
                if process.poll() is not None:
                    raise RuntimeError("Analytics server exited during startup. See api-server.log.")
                time.sleep(0.1)
            else:
                raise RuntimeError("Analytics server failed to start. See api-server.log.")
            yield address
            if process.poll() is not None:
                raise RuntimeError("Analytics server exited during verification. See api-server.log.")
            codes["api-server"] = 0
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            if process.returncode:
                codes["api-server"] = process.returncode


def verify(probe):
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    artifact = Path(mkdtemp(prefix="probe-" if probe else "verify-", dir=ARTIFACTS))
    print(f"Artifacts: {artifact.relative_to(ROOT)}", flush=True)
    codes = {}
    try:
        with TemporaryDirectory(prefix="toyama-loop-") as tmp, \
                (artifact / "service.log").open("w", encoding="utf-8") as log:
            seed(Path(tmp))
            with FixtureServer(Path(tmp), log=log) as service:
                thread = threading.Thread(target=service.serve_forever)
                thread.start()
                try:
                    env = {
                        **os.environ,
                        "LOOP_BASE_URL": service.url,
                        "LOOP_BROWSER_REPORT": str(artifact / "playwright.json"),
                        "LOOP_BROWSER_RESULTS": str(artifact / "browser"),
                        "LOOP_PROBE": "1" if probe else "0",
                    }
                    # Stage 1 always serves the frontend and API from the same loopback origin.
                    env["VITE_API_ORIGIN"] = ""
                    env["VITE_STRANDS_ANALYSIS"] = "fixed"
                    fixture = Path(tmp) / "parquet"
                    commands = {
                        "pytest": (HERE, [str(ROOT / ".venv/bin/python"), "-m", "pytest", "-q",
                                           "tests", f"--junitxml={artifact / 'pytest.xml'}"]),
                        "vitest": (HERE, [str(HERE / "node_modules/.bin/vitest"), "run"]),
                        "typecheck": (ROOT, ["npm", "run", "typecheck"]),
                        "typecheck_tests": (ROOT, [str(ROOT / "node_modules/.bin/tsc"), "-p", "tsconfig.test.json"]),
                        "build": (ROOT, ["npm", "run", "build"]),
                        "vitest_contracts": (ROOT, ["npm", "test"]),
                        "web-typecheck": (ROOT, ["npm", "--prefix", "apps/web", "run", "typecheck"]),
                        "web-build": (ROOT, ["npm", "--prefix", "apps/web", "run", "build"]),
                        "fixture-build": (ROOT, ["npm", "run", "fixture:build", "--", "--output", str(fixture)]),
                    }
                    for name, (cwd, command) in commands.items():
                        codes[name] = run_step(name, command, artifact, env, cwd=cwd)
                    if codes["build"] == codes["web-build"] == codes["fixture-build"] == 0:
                        with analytics_server(artifact, fixture, env, codes) as origin:
                            env["LOOP_ANALYTICS_URL"] = origin
                            command = [str(HERE / "node_modules/.bin/playwright"), "test"]
                            if not probe and env.get("LOOP_E2E_GREP"):
                                command.extend(["--grep", env["LOOP_E2E_GREP"]])
                            codes["playwright"] = run_step("playwright", command, artifact, env)
                    else:
                        codes.update({"api-server": None, "playwright": None})
                finally:
                    service.shutdown()
                    thread.join()
    except Exception:
        codes["harness"] = 1
        (artifact / "harness.log").write_text(traceback.format_exc(), encoding="utf-8")
        raise
    finally:
        status = int(any(codes.values()))
        (artifact / "exit-codes.json").write_text(
            json.dumps({"verify": status, **codes}, indent=2) + "\n", encoding="utf-8"
        )
    return status, artifact


def verify_failure_detection():
    status, artifact = verify(probe=True)
    codes = json.loads((artifact / "exit-codes.json").read_text())
    report = artifact / "playwright.json"
    stats = json.loads(report.read_text())["stats"] if report.exists() else {}
    expected_codes = {
        "verify": 1, "pytest": 0, "vitest": 0, "typecheck": 0, "typecheck_tests": 0,
        "build": 0, "vitest_contracts": 0, "web-typecheck": 0, "web-build": 0, "fixture-build": 0,
        "api-server": 0, "playwright": 1,
    }
    if (
        status != 1 or codes != expected_codes or stats.get("unexpected") != 1
        or "intentional harness failure" not in (artifact / "playwright.log").read_text()
        or not list((artifact / "browser").rglob("test-failed-*.png"))
        or not list((artifact / "browser").rglob("trace.zip"))
        or not list((artifact / "browser").rglob("vertical-slice.png"))
    ):
        raise RuntimeError(f"Expected failure evidence missing or unrelated tests failed: {artifact}")
    print("Pipeline detected the intended assertion and saved the browser screenshot and trace.")


def logs():
    files = [STATE / "service.log"]
    for prefix in ("verify-", "probe-"):
        runs = sorted(ARTIFACTS.glob(f"{prefix}*"), key=lambda path: path.stat().st_mtime)
        if runs:
            files.extend(sorted(runs[-1].glob("*.log")))
            files.append(runs[-1] / "exit-codes.json")
    for path in files:
        if path.is_file():
            print(f"\n== {path.relative_to(ROOT)} ==\n{path.read_text(errors='replace')}")


def main(command):
    if command == "up":
        up()
    elif command == "down":
        down()
    elif command == "seed":
        seed(STATE)
        print("Synthetic fixture seeded.")
    elif command == "reset":
        down()
        seed(STATE)
        print("Synthetic fixture reset. Use make up to start the service.")
    elif command == "verify":
        return verify(probe=os.environ.get("LOOP_PROBE") == "1")[0]
    elif command == "probe":
        verify_failure_detection()
    elif command == "logs":
        logs()
    else:
        raise RuntimeError(f"Unknown command: {command}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1]))
    except (OSError, ValueError, RuntimeError) as exc:
        print(exc, file=sys.stderr)
        sys.exit(1)
