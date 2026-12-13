import io
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from tools.daily_lambda import app

ANNUAL_FILES = {
    "annual-events.json": "[]",
    "bronze/receipts/2026-01-09/14/prior.json": "{}",
    "bronze/originals/figure.csv": "count\n15\n",
}


class Bucket:
    def __init__(self, data):
        self.data = data
        self.writes = 0

    def get_object(self, *, Bucket, Key):
        assert Bucket == "test" and Key == app.KEY
        return {"Body": io.BytesIO(self.data), "ETag": '"original"', "ContentLength": len(self.data)}

    def put_object(self, *, Bucket, Key, Body, ContentType, IfMatch):
        assert Bucket == "test" and Key == app.KEY and IfMatch == '"original"'
        self.data = Body
        self.writes += 1


def seed(tmp_path):
    folder = tmp_path / "bronze/receipts"
    folder.mkdir(parents=True)
    (folder / "sample.json").write_text("{}")
    return app.pack(tmp_path)


def add_annual_history(root):
    files = {**ANNUAL_FILES, "README.md": "notes", "report.csv": "counts", "watch.pid": "1",
             "bronze/receipts/receipt-not-in-date-directory.json": "{}", "bronze/notes.json": "{}"}
    for relative, content in files.items():
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)


@pytest.mark.parametrize("history_path", ["history", "daily/bronze/history"])
def test_seed_cli_packages_external_annual_history_and_leaves_input_alone(tmp_path, history_path):
    daily = tmp_path / "daily"
    seed(daily)
    annual = tmp_path / history_path
    add_annual_history(annual)
    output = tmp_path / "state.zip"
    subprocess.run([sys.executable, app.__file__, str(daily), str(output), "--annual-root", str(annual)],
                   check=True)
    assert not (daily / "annual").exists()
    assert (annual / "report.csv").is_file()
    with ZipFile(output) as archive:
        assert set(archive.namelist()) == {
            "bronze/receipts/sample.json",
            *("annual/" + name for name in ANNUAL_FILES),
        }
    dst = tmp_path / "restored"
    app.restore(output.read_bytes(), dst)
    assert app.pack(dst) == output.read_bytes()


def test_smoke_reuses_gpu_input_without_copying_the_previous_publication(tmp_path):
    directory = tmp_path / "day-ahead/2026-12-14"
    directory.mkdir(parents=True)
    (directory / "gpu.json").write_text("gpu result")
    (directory / "gold_forecast.json").write_text("already issued")
    bucket = Bucket(seed(tmp_path))

    def check(root, through, mode):
        trial = root / "day-ahead/2026-12-14"
        assert (trial / "gpu.json").read_text() == "gpu result"
        assert not (trial / "gold_forecast.json").exists()
        return {"forecast": {"available": 1}, "errors": []}

    assert not app.run(bucket, "test", "2099-01-01", "smoke", check)["committed"]
    assert bucket.writes == 0


def test_dry_run_hides_prior_results_and_never_overwrites_them(tmp_path):
    issued = tmp_path / "day-ahead"
    issued.mkdir()
    (issued / "old.json").write_text("{}")
    bucket = Bucket(seed(tmp_path))

    def check(root, through, mode):
        assert mode == "smoke" and not (root / "day-ahead").exists()
        assert (root / "bronze/receipts/sample.json").exists()
        (root / "network-paused.json").write_text("{}")
        return {"forecast": {"available": 1}, "errors": []}

    assert not app.run(bucket, "test", "2099-01-01", "smoke", check)["committed"]
    assert bucket.writes == 0


@pytest.mark.parametrize("mode", ["smoke", "scheduled"])
def test_cycle_preserves_annual_inputs_and_keeps_smoke_off_s3(tmp_path, mode):
    add_annual_history(tmp_path / "annual")
    bucket = Bucket(seed(tmp_path))

    def check(root, through, run_mode):
        assert run_mode == mode
        for relative, content in ANNUAL_FILES.items():
            assert (root / "annual" / relative).read_text() == content
        forecast = root / "day-ahead"
        forecast.mkdir(exist_ok=True)
        (forecast / "sample.json").write_text("{}")
        return {"forecast": {"available": 1}, "errors": []}

    assert app.run(bucket, "test", "2099-01-01", mode, check)["committed"] == (mode == "scheduled")
    with ZipFile(io.BytesIO(bucket.data)) as archive:
        for relative, content in ANNUAL_FILES.items():
            assert archive.read("annual/" + relative).decode() == content
        assert ("day-ahead/sample.json" in archive.namelist()) == (mode == "scheduled")
    if mode == "scheduled":
        assert not app.run(bucket, "test", "2099-01-01", mode, check)["committed"]
    assert bucket.writes == (mode == "scheduled")


def test_annual_history_counts_toward_combined_size_limit(tmp_path, monkeypatch):
    seed(tmp_path)
    monkeypatch.setattr(app, "MAX_EXPANDED", len("[]"))
    app.pack(tmp_path)
    add_annual_history(tmp_path / "annual")
    with pytest.raises(ValueError, match="size limit"):
        app.pack(tmp_path)


def test_explicit_history_requires_a_calendar(tmp_path):
    daily = tmp_path / "daily"
    seed(daily)
    annual = tmp_path / "history"
    annual.mkdir()
    with pytest.raises(ValueError, match="annual-events"):
        app.pack(daily, annual_root=annual)


def test_annual_calendar_link_is_rejected(tmp_path):
    daily = tmp_path / "daily"
    seed(daily)
    annual = tmp_path / "history"
    annual.mkdir()
    external = tmp_path / "calendar.json"
    external.write_text("[]")
    (annual / "annual-events.json").symlink_to(external)
    with pytest.raises(ValueError, match="Unexpected link"):
        app.pack(daily, annual_root=annual)


def test_incomplete_acquisition_keeps_progress_and_signals_failure(tmp_path):
    bucket = Bucket(seed(tmp_path))

    def slow(root, through, mode):
        (root / "network-paused.json").write_text("{}")
        return {"errors": ["paused"]}

    for _ in range(2):
        with pytest.raises(RuntimeError, match="acquisition"):
            app.run(bucket, "test", "2099-01-01", "scheduled", slow)
    assert bucket.writes == 1
    assert app.run(bucket, "test", "2000-01-01", "scheduled", slow) == {"finished": True}


@pytest.mark.parametrize("member", [
    "bronze/../../outside.json",
    "annual/bronze/receipts/2026-01-09/../../outside.json",
    "annual/report.csv",
])
def test_reject_unsafe_archive(tmp_path, member):
    stream = io.BytesIO()
    with ZipFile(stream, "w") as archive:
        archive.writestr(member, "{}")
    with pytest.raises(ValueError, match="member"):
        app.restore(stream.getvalue(), tmp_path)
