"""DuckDB settings and manifest helpers shared by snapshot readers and writers."""
import hashlib
import json
from pathlib import Path

import duckdb

from toyama_pulse.contracts.constants import TIMEZONE

LOCAL_MANIFEST = "manifest.json"
FABRIC_MANIFEST = "_fabric_export_manifest.json"


def connect():
    db = duckdb.connect(config={
        "threads": 1, "autoload_known_extensions": False, "autoinstall_known_extensions": False,
    })
    db.execute("SET TimeZone = ?", [TIMEZONE])
    return db


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, content):
    path.write_text(json.dumps(content, ensure_ascii=False, sort_keys=True, indent=2) + "\n", encoding="utf-8")


def sha256(path: Path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def copy_parquet(db, query, path: Path):
    escaped_path = str(path).replace("'", "''")
    db.execute(f"COPY ({query}) TO '{escaped_path}' (FORMAT PARQUET, COMPRESSION ZSTD)")
