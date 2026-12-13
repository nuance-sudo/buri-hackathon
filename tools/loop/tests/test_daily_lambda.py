import io
from pathlib import Path
import sys
from zipfile import ZipFile

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from tools.daily_lambda import app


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


def test_reject_unsafe_archive(tmp_path):
    stream = io.BytesIO()
    with ZipFile(stream, "w") as archive:
        archive.writestr("bronze/../../outside.json", "{}")
    with pytest.raises(ValueError, match="member"):
        app.restore(stream.getvalue(), tmp_path)
