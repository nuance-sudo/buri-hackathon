#!/usr/bin/env bash
# Stream a disposable copy. No S3, site download or persistence inside the function.
set -euo pipefail
cd "$(dirname "$0")/../.."
size=$(stat -c %s "${1:?Pass a seed zip path}")
docker run --rm -i --user 1000:1000 --read-only --tmpfs /tmp --network "${BUILD_NETWORK:-none}" --entrypoint /var/lang/bin/python3 toyama-daily:cpu -c '
import app, json, resource, sys, time, signal
signal.alarm(560)
import boto3
from tempfile import TemporaryDirectory
s3 = boto3.client("s3", region_name="ap-northeast-1", aws_access_key_id="offline", aws_secret_access_key="offline")
assert "IfMatch" in s3.meta.service_model.operation_model("PutObject").input_shape.members
from pathlib import Path
from datetime import datetime, timedelta

with TemporaryDirectory() as folder:
    start = time.monotonic()
    root = Path(folder)
    print("Loading ledger", flush=True)
    signal.alarm(45)
    data = sys.stdin.buffer.read(int(sys.argv[1]))
    signal.alarm(540)
    app.restore(data, root)
    print("Checking offline inference", flush=True)
    # Re-run CPU Small publication in isolation. Stored GPU output must not be adopted.
    target = root / "scratch"
    target.mkdir()
    app.trial_inputs(root, target)
    tomorrow = (datetime.now(app.JST).date() + timedelta(days=1)).isoformat()
    through = sys.argv[2] or tomorrow
    result = app.run_node(target, through, "smoke")
    assert not result["errors"], result
    forecast = result["forecast"]
    primary = forecast["primary_model"]
    assert primary == "chronos_small", primary
    assert forecast["day"] == tomorrow and forecast["slots"] in (1944, 2592) and forecast["available"] > 0
    directory = target / "day-ahead" / tomorrow
    initial = json.loads((directory / "gold_forecast.json").read_bytes())
    assert "gpu_sha256" not in initial and "chronos_base" not in initial["models"]
    assert not any(r["model"] == "chronos_base" for r in initial["rows"])
    assert len([r for r in initial["rows"] if r["model"] == primary]) == 648
    if (directory / "weather-run.json").is_file():
        assert result["weather"]["weather_version"] == "toyama-chronos-weather-v2"
        assert result["weather"]["available"] > 0
        assert (directory / "gold_weather.json").is_file()
    for name in ("gold_weather.json", "gold_outlook.json"):
        if (directory / name).is_file():
            assert json.loads((directory / name).read_bytes())["primary_model"] == primary
    assert app.run_node(target, through, "smoke")["forecast"]["status"] == "unchanged"
    print(json.dumps({"primary_model":primary, "outlook":result.get("outlook"), "weather":result.get("weather"), "annual_profiles": result["annual_profiles"], "rows":forecast["slots"], "available":forecast["available"],
                      "elapsed_s":time.monotonic()-start,
                      "peak_child_kib":resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss}))
' "$size" "${2:-}" < "$1"
