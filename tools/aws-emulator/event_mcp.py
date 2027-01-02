"""Run the built MCP entry with disposable Secrets Manager and S3 on loopback."""
import json
import os
import secrets
import socket
import subprocess
import time
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp
from urllib.request import build_opener, ProxyHandler, Request
from zipfile import ZipFile

import run
from smoke import emulator_session, require


def check(work, port, directory):
    client, _, creds = emulator_session(port, directory, signing=True)
    s3 = client("s3")
    bucket = "kanburi-candidates"
    s3.create_bucket(Bucket=bucket)
    token = secrets.token_hex(32)
    arn = client("secretsmanager").create_secret(Name="test/events", SecretString=token)["ARN"]
    with socket.socket() as sock:
        sock.bind((run.BIND, 0))
        address = f"127.0.0.1:{sock.getsockname()[1]}"
    with ZipFile(run.ROOT / "apps/event-mcp/dist/intake.zip") as archive:
        archive.extract("index.js", work)
    env = dict(run.child_env(work), AWS_ACCESS_KEY_ID=creds.access_key,
               AWS_SECRET_ACCESS_KEY=creds.secret_key, AWS_REGION="us-east-1",
               NODE_EXTRA_CA_CERTS=str(directory / "ca.pem"), AWS_ENDPOINT_URL=f"https://127.0.0.1:{port}",
               AWS_LAMBDA_HTTP_ENDPOINT=address, EVENT_BUCKET=bucket, TOKEN_SECRET_ARN=arn)
    node = subprocess.Popen(["node", "index.js"], cwd=work, env=env)
    try:
        for _ in range(100):
            require(node.poll() is None, "Web function exited")
            with socket.socket() as sock:
                if not sock.connect_ex((run.BIND, int(address.split(":")[1]))):
                    break
            time.sleep(.05)
        args = json.loads((run.ROOT / "apps/event-mcp/sample.json").read_text(encoding="utf-8"))
        payload = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                   "params": {"name": "save_event_candidates", "arguments": args}}
        for expected in ("saved", "duplicate"):
            req = Request("http://" + address + "/mcp", data=json.dumps(payload).encode(),
                          headers={"Authorization": "Bearer " + token, "Content-Type": "application/json",
                                   "Accept": "application/json, text/event-stream"})
            with build_opener(ProxyHandler({})).open(req, timeout=10) as response:
                result = json.load(response)["result"]
                require(json.loads(result["content"][0]["text"])["result"] == expected, str(result))
        objects = s3.list_objects_v2(Bucket=bucket)["Contents"]
        require(len(objects) == 1, "Expected one object")
        body = json.load(s3.get_object(Bucket=bucket, Key=objects[0]["Key"])["Body"])
        require(objects[0]["Key"].startswith("events/test/raw/grok-web/"), "Test escaped sandbox")
        require("verification" not in body and body["version"] == 2, "Unexpected object")
        event = body["items"][0]
        require(event["observations"][0]["value"] == 250 and
                event["previous_editions"][0]["observations"][0]["value"] == 180, "Metrics mixed")
        require(event["venue_reference"]["name"] == event["venue"], "Missing venue")
        require(event["programme"] == args["items"][0]["programme"], "Programme evidence lost")
        print("PASS Web Function ZIP -> Secrets Manager -> S3 conditional write")
    finally:
        node.terminate()
        node.wait(timeout=5)


if __name__ == "__main__":
    run.ARTIFACTS.mkdir(parents=True, exist_ok=True)
    harness = run.Verification(Path(mkdtemp(prefix="events-", dir=run.ARTIFACTS)))
    with TemporaryDirectory() as temp:
        work = Path(temp)
        binary = os.environ.get("AWS_EMULATOR_BIN", "aws-emulator")
        emulator = harness.start("emulator", [binary, "--bind", run.BIND, "--port", "0",
                                             "--auth", "on", "--telemetry", "off"], run.child_env(work))
        try:
            check(work, *harness.health(emulator, work))
        finally:
            run.stop(emulator)
