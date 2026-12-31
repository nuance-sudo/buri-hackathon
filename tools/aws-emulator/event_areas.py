"""Run the S3 → Lambda → authenticated map preview check against a disposable emulator."""
import argparse
import os
import selectors
from contextlib import ExitStack
import io
import json
import subprocess
import time
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp

import run
from smoke import emulator_session

BUCKET = "kanburi-candidates"
SNAPSHOTS = "kanburi-snapshots"
OUTPUT = "events/derived/map-events.json"


def install(client, name):
    # Emulator's embedded S3 SDK lacks IfMatch/IfNoneMatch. Forward the actual
    # notification to the local Node runtime, using only this disposable bucket.
    code = io.BytesIO()
    with zipfile.ZipFile(code, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("index.js", """
const {S3Client, PutObjectCommand} = require("@aws-sdk/client-s3");
exports.handler = async event => {
  const {bucket, object} = event.Records[0].s3;
  await new S3Client({}).send(new PutObjectCommand({
    Bucket: bucket.name, Key: "notifications/" + object.key.split("/").pop(), Body: JSON.stringify(event)
  }));
};
""")
    return client("lambda").create_function(
        FunctionName=name, Code={"ZipFile": code.getvalue()}, Handler="index.handler",
        Runtime="nodejs24.x", Role="arn:aws:iam::000000000000:role/test", Timeout=30,
        Environment={"Variables": dict(EVENT_BUCKET=BUCKET,
            PREVIEW_CLIENT_ID="local", ALLOWED_ORIGIN="https://preview.invalid")},
    )["FunctionArn"]


def process_notification(s3, filename, env):
    for _ in range(80):
        try:
            notice = s3.get_object(Bucket=BUCKET, Key="notifications/" + filename)["Body"].read()
            break
        except s3.exceptions.NoSuchKey:
            time.sleep(.25)
    else:
        raise RuntimeError("Missing S3 notification")
    with TemporaryDirectory(dir=run.ARTIFACTS) as temp:
        entry = Path(temp) / "processor.cjs"
        entry.write_bytes((run.ROOT / "dist/event-processor/index.js").read_bytes())
        subprocess.run(["node", "-e", """
const {handler} = require(process.argv[1]);
handler(JSON.parse(require("node:fs").readFileSync(0, "utf8"))).catch(e => {
  console.error(e.name); process.exitCode = 1;
});
""", str(entry)], input=notice, env=env, check=True, timeout=40)


def exercise(client, inputs, env, stack):
    s3 = client("s3")
    s3.create_bucket(Bucket=BUCKET)
    s3.create_bucket(Bucket=SNAPSHOTS)
    arn = install(client, "process-events")
    client("lambda").add_permission(FunctionName=arn, StatementId="s3", Action="lambda:InvokeFunction",
        Principal="s3.amazonaws.com", SourceArn="arn:aws:s3:::" + BUCKET)
    s3.put_bucket_notification_configuration(Bucket=BUCKET, NotificationConfiguration={
        "LambdaFunctionConfigurations": [
            dict(LambdaFunctionArn=arn, Events=["s3:ObjectCreated:*"], Filter={"Key": {
                "FilterRules": [{"Name": "prefix", "Value": "events/raw/" + channel + "/"}]}})
            for channel in ("grok-x", "grok-web")
        ]})
    count = 0
    for index, path in enumerate(sorted(inputs, key=lambda p: json.loads(p.read_bytes())["discovered_by"])):
        raw = path.read_bytes()
        receipt = json.loads(raw)
        count += len(receipt["items"])
        key = f"events/raw/{receipt['discovered_by']}/{receipt['run_id']}/{path.name}"
        s3.put_object(Bucket=BUCKET, Key=key, Body=raw, IfNoneMatch="*")
        process_notification(s3, path.name, dict(env, EVENT_BUCKET=BUCKET, EVENT_OUTPUT_BUCKET=SNAPSHOTS))
        data = json.loads(s3.get_object(Bucket=SNAPSHOTS, Key=OUTPUT)["Body"].read())
        assert sum(len(row["sources"]) for row in data["rows"]) == count
        print(count, "sources →", len(data["rows"]), "events", flush=True)
        if index == 0:
            browser = subprocess.Popen(["node", "tools/aws-emulator/event-map.cjs"], env=env, start_new_session=True,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
            stack.callback(run.stop, browser)
            with selectors.DefaultSelector() as selector:
                selector.register(browser.stdout, selectors.EVENT_READ)
                if not selector.select(timeout=60) or browser.stdout.readline().strip() != "READY":
                    raise RuntimeError("Browser did not load first batch")
    output, _ = browser.communicate("refresh\n", timeout=95)
    print(output)
    if browser.returncode:
        raise RuntimeError("Browser check failed")
    assert count == 36 and len(data["rows"]) == 27


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("binary", type=Path)
    parser.add_argument("receipts", nargs=2, type=Path)
    args = parser.parse_args()
    run.ARTIFACTS.mkdir(parents=True, exist_ok=True)
    harness = run.Verification(Path(mkdtemp(dir=run.ARTIFACTS)))
    with TemporaryDirectory() as temp:
        work = Path(temp)
        emu = harness.start("emulator", [str(args.binary.resolve()), "--bind", run.BIND,
            "--port", "0", "--auth", "on", "--telemetry", "off"], run.child_env(work))
        try:
            port, directory = harness.health(emu, work)
            client, _, creds = emulator_session(port, directory, signing=True)
            env = dict(os.environ, AWS_ENDPOINT_URL=f"https://127.0.0.1:{port}", AWS_REGION="us-east-1",
                AWS_ACCESS_KEY_ID=creds.access_key, AWS_SECRET_ACCESS_KEY=creds.secret_key,
                NODE_EXTRA_CA_CERTS=str(directory / "ca.pem"), EVENT_BUCKET=SNAPSHOTS,
                ALLOWED_ORIGIN="https://preview.invalid", PREVIEW_CLIENT_ID="local")
            with ExitStack() as stack:
                exercise(client, args.receipts, env, stack)
        finally:
            run.stop(emu)


if __name__ == "__main__":
    main()
