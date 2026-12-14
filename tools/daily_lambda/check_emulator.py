"""Exercise the Lambda state handoff against a disposable loopback S3 bucket."""
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

from botocore.exceptions import ClientError

import app

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "aws-emulator"))
from run import BIND, Verification, child_env, stop
from smoke import emulator_session


def check(client, base):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    from tools.forecast.event_decisions import read_api_key

    secrets = client("secretsmanager")
    arn = secrets.create_secret(Name="fixture/openai", SecretString='{"OPENAI_API_KEY":"synthetic"}')["ARN"]
    with patch("boto3.client", return_value=secrets):
        assert read_api_key(arn) == "synthetic"
    print("Read a synthetic API key from the loopback Secrets Manager")
    bucket = "forecast-synthetic"
    s3 = client("s3")
    s3.create_bucket(Bucket=bucket)
    seed = base / "seed"
    receipts = seed / "bronze/receipts"
    receipts.mkdir(parents=True)
    (receipts / "synthetic.json").write_text("{}")
    annual = base / "annual-history"
    (annual / "bronze/receipts/2026-01-09/14").mkdir(parents=True)
    (annual / "bronze/receipts/2026-01-09/14/prior.json").write_text("{}")
    (annual / "annual-events.json").write_text("[]")
    state = app.pack(seed, annual_root=annual)
    initial = s3.put_object(Bucket=bucket, Key=app.KEY, Body=state, IfNoneMatch="*")

    def cycle(folder, through, mode):
        assert (folder / "bronze/receipts/synthetic.json").read_text() == "{}"
        assert (folder / "annual/annual-events.json").read_text() == "[]"
        assert (folder / "annual/bronze/receipts/2026-01-09/14/prior.json").read_text() == "{}"
        target = folder / "day-ahead/2099-01-01/gold_forecast.json"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text('{"fixture":1}')
        return {"errors": [], "forecast": {"available": 1}}

    def tick(mode):
        return app.run(s3, bucket, "2099-01-01", mode, cycle=cycle)["committed"]

    assert not tick("smoke")
    assert tick("scheduled")
    assert not tick("scheduled")
    try:
        s3.put_object(Bucket=bucket, Key=app.KEY, Body=state, IfMatch=initial["ETag"])
    except ClientError as error:
        assert error.response["ResponseMetadata"]["HTTPStatusCode"] == 412
    else:
        raise AssertionError("Stale conditional write unexpectedly succeeded")
    assert not tick("scheduled")
    print("S3 seed, dry run, commit, replay and stale-writer protection passed")


def main():
    with TemporaryDirectory() as temporary:
        base = Path(temporary)
        verify = Verification(base)
        env = child_env(base)
        binary = os.environ.get("AWS_EMULATOR_BIN") or "aws-emulator"
        process = verify.start("emulator", [
            binary, "--bind", BIND, "--port", "0", "--auth", "on", "--telemetry", "off",
        ], env)
        try:
            port, directory = verify.health(process, base)
            client, _ = emulator_session(port, directory)
            check(client, base)
        finally:
            stop(process)


if __name__ == "__main__":
    main()
