"""Run a bounded Toyama forecast trial with one conditional S3 commit per tick."""

from datetime import date, datetime, timedelta, timezone
from io import BytesIO
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
import sys
import time
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

KEY = "forecast/state.zip"
JST = timezone(timedelta(hours=9))
MAX_ARCHIVE = 128 * 1024**2
MAX_EXPANDED = 384 * 1024**2


def accepted(path):
    member = PurePosixPath(path)
    parts = member.parts
    if not parts or member.is_absolute() or any(part.startswith(".") for part in parts):
        return False
    if parts[0] == "annual":
        return (
            parts == ("annual", "annual-events.json")
            or (parts[:3] == ("annual", "bronze", "receipts") and len(parts) == 6 and member.suffix == ".json")
            or (parts[:3] == ("annual", "bronze", "originals") and len(parts) == 4 and member.suffix == ".csv")
        )
    return (parts[0] in ("bronze", "day-ahead", "intraday", "network-paused.json")
            and member.suffix in (".json", ".csv"))


def ledger_files(root, annual_root):
    """Attach the annual history at a fixed path in the state archive."""
    if annual_root is None:
        annual_root = root / "annual"
    elif not (annual_root / "annual-events.json").is_file():
        raise ValueError("Expected annual-events.json in the annual history directory")
    if annual_root.is_symlink():
        raise ValueError("Unexpected link in the annual history")
    annual_path = annual_root.resolve()
    for source, prefix in ((root, ""), (annual_root, "annual/")):
        source_path = source.resolve()
        for file in source.rglob("*"):
            relative = file.relative_to(source)
            if not prefix and (relative.parts[0] == "annual" or
                               (source_path != annual_path and annual_path in (source_path / relative).parents)):
                continue
            name = prefix + relative.as_posix()
            if not accepted(name):
                continue
            if file.is_symlink() or source_path not in file.resolve().parents:
                raise ValueError("Unexpected link in the ledger")
            if file.is_file():
                yield PurePosixPath(name), file


def pack(root, annual_root=None):
    """Stable bytes let an unchanged run skip the S3 write."""
    output = BytesIO()
    size = 0
    with ZipFile(output, "w") as archive:
        for name, file in sorted(ledger_files(root, annual_root)):
            size += file.stat().st_size
            if size > MAX_EXPANDED:
                raise ValueError("Ledger exceeds the trial size limit")
            archive.writestr(ZipInfo(name.as_posix()), file.read_bytes(), compress_type=ZIP_DEFLATED)
    if output.tell() > MAX_ARCHIVE:
        raise ValueError("Archive exceeds the trial size limit")
    return output.getvalue()


def restore(data, root):
    with ZipFile(BytesIO(data)) as archive:
        if sum(f.file_size for f in archive.infolist()) > MAX_EXPANDED:
            raise ValueError("Expanded ledger too large")
        for entry in archive.infolist():
            if not accepted(entry.filename):
                raise ValueError("Invalid ledger member")
            path = root / entry.filename
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as out:
                out.write(archive.read(entry))
    if not (root / "bronze/receipts").is_dir():
        raise ValueError("Seed the ledger with verified camera receipts first")


def trial_inputs(root, check):
    """Replay with frozen models, weather inputs and any previously saved GPU inference."""
    (root / "bronze").rename(check / "bronze")
    if (root / "annual").exists():
        (root / "annual").rename(check / "annual")
    for pattern in ("snow-model.json", "pm-model.json", "*/snow-inputs.json", "*/gpu.json"):
        for source in (root / "day-ahead").glob(pattern):
            target = check / source.relative_to(root)
            target.parent.mkdir(exist_ok=True, parents=True)
            source.rename(target)
    model = root / "day-ahead/weather-model.json"
    if model.is_file():
        (check / "day-ahead").mkdir(exist_ok=True)
        model.rename(check / "day-ahead/weather-model.json")
        for run in (root / "day-ahead").glob("*/weather-run.json"):
            target = check / run.relative_to(root)
            target.parent.mkdir(exist_ok=True)
            run.rename(target)


def event_classification(root, through, mode, env):
    # Only the fixed pair of public announcements can be classified. No ledger is sent.
    if mode != "scheduled" or not os.getenv("OPENAI_SECRET_ARN") or datetime.now(JST).hour < 21:
        return None
    try:
        day = json.loads(subprocess.check_output(
            ["node", "dist/passages/lambda-cycle.js", str(root), through, "event-check"],
            env=env, text=True, timeout=8,
        ))
        if not day:
            return None
        # Bound the whole optional task, including DNS, both pages and the API calls.
        result = json.loads(subprocess.check_output(
            [sys.executable, "-m", "tools.forecast.event_decisions"], text=True,
            stderr=subprocess.DEVNULL, timeout=40,
        ))
        if result.get("status") == "classified":
            return {"day": day, **result["classification"]}
        print("Event classification unavailable:", result["status"])
    except (OSError, ValueError, subprocess.SubprocessError):
        print("Event classification unavailable")
    return None


def run_node(root, through, mode):
    env = {k: v for k, v in os.environ.items() if not k.startswith(("AWS_", "OPENAI_"))}
    # Share the existing 525 s budget so S3 still has time to commit the ledger.
    deadline = time.monotonic() + 525
    classification = event_classification(root, through, mode, env)
    output = subprocess.check_output(
        ["node", "dist/passages/lambda-cycle.js", str(root), through, mode],
        env=env, text=True, input=json.dumps(classification), timeout=max(1, deadline - time.monotonic()),
    )
    return json.loads(output)


def run(s3, bucket, through, mode, cycle=run_node):
    today = datetime.now(JST).date()
    if today > date.fromisoformat(through) + timedelta(days=3):
        return {"finished": True}
    response = s3.get_object(Bucket=bucket, Key=KEY)
    with response["Body"] as body:
        if response["ContentLength"] > MAX_ARCHIVE:
            raise ValueError("Archive too large")
        original = body.read()
    with TemporaryDirectory() as folder:
        root = Path(folder)
        restore(original, root)
        if mode == "smoke":
            # Do not let an already-issued forecast skip the model check.
            check = root / "trial"
            check.mkdir()
            trial_inputs(root, check)
            root = check
        result = cycle(root, through, mode)
        if mode == "smoke":
            # A smoke invocation may exercise issuing, but must never publish a trial.
            result["committed"] = False
        else:
            data = pack(root)
            result["committed"] = data != original
            if data != original:
                if datetime.now(JST).date() != today:
                    raise RuntimeError("JST day changed before commit")
                # S3 is authoritative. A stale writer must fail and reload the winner.
                s3.put_object(Bucket=bucket, Key=KEY, Body=data, ContentType="application/zip",
                              IfMatch=response["ETag"])
    print(json.dumps(result, ensure_ascii=False))
    if mode == "smoke" and not result.get("forecast", {}).get("available"):
        raise RuntimeError("No usable trial forecast")
    if result["errors"] or result.get("acquisition", {}).get("status") == "paused":
        raise RuntimeError("Check acquisition and forecast logs before resuming")
    return result


def handler(event, context):
    if event == {"action": "event-smoke"}:
        from tools.forecast.event_decisions import check_connection
        return check_connection(os.getenv("OPENAI_SECRET_ARN"))
    if event not in ({}, {"action": "smoke"}):
        raise ValueError("Unexpected daily event")
    import boto3
    return run(boto3.client("s3"), os.environ["BUCKET"], os.environ["THROUGH"],
               "smoke" if event else "scheduled")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Package a local ledger to seed S3 once")
    parser.add_argument("root", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--annual-root", type=Path, help="Directory with the annual calendar and bronze history")
    args = parser.parse_args()
    data = pack(args.root, annual_root=args.annual_root)
    with TemporaryDirectory() as folder:
        restore(data, Path(folder))
    with args.output.open("xb") as output:
        output.write(data)
