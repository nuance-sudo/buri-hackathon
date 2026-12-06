import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest

from toyama_pulse.adapters.duckdb_local import DuckDBParquetAdapter
from toyama_pulse.adapters.fabric_snapshot import FabricLakehouseSnapshotAdapter
from toyama_pulse.adapters.storage import FABRIC_MANIFEST, connect, copy_parquet, read_json, sha256, write_json
from toyama_pulse.parity import verify_parity


def compare(local, fabric):
    with DuckDBParquetAdapter(local) as local_repo, FabricLakehouseSnapshotAdapter(fabric) as fabric_repo:
        return verify_parity(local_repo, fabric_repo, target_dates=["2025-05-01", "2026-05-01", "2026-05-04",
                                                                     "2026-05-11"],
                             event_ids=["SYN_EVT_01", "SYN_EVT_02", "SYN_EVT_03", "SYN_EVT_04"])


def run_cli(local, fabric, report):
    module_root = Path(__file__).resolve().parents[1] / "src"
    return subprocess.run(
        [sys.executable, "-m", "toyama_pulse.parity", "--local", str(local), "--fabric",
         str(fabric), "--report", str(report)], capture_output=True, text=True, check=False,
        env={**os.environ, "PYTHONPATH": str(module_root)},
    )


def rewrite(directory, manifest, table, sql):
    entry = manifest["tables"][table]
    for file in entry["files"]:
        path = directory / file
        temp = path.with_suffix(".new")
        with connect() as db:
            db.read_parquet(str(path)).create_view("original")
            copy_parquet(db, sql, temp)
        temp.replace(path)
        entry["files"][file] = sha256(path)


def test_positive_multipart_snapshot_and_cli(local_snapshot, fabric_snapshot, tmp_path):
    report = compare(local_snapshot, fabric_snapshot)
    assert report.passed, report.to_dict()
    assert all(report.checks.values()) and not report.diffs
    path = tmp_path / "report.json"
    result = run_cli(local_snapshot, fabric_snapshot, path)
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == read_json(path) == report.to_dict()
    with FabricLakehouseSnapshotAdapter(fabric_snapshot) as repo:
        assert all(len(table["parts"]) == 2 for table in repo.describe_tables().values())


@pytest.mark.parametrize(("table", "sql", "category", "expected"), [
    pytest.param("fact_pedestrian_hourly",
                 "SELECT * REPLACE (coalesce(passing_count, 0) AS passing_count) FROM original",
                 "null_zero_and_finite", "NULL differs from numeric zero", id="pedestrian-null-as-zero"),
    pytest.param("fact_pedestrian_hourly",
                 "SELECT * REPLACE (observed_at_jst + INTERVAL '9 hour' AS observed_at_jst) FROM original",
                 "governance", "Timestamp does not align", id="nine-hour-utc-offset"),
    pytest.param("fact_transit_stop_hourly",
                 "SELECT * REPLACE (coalesce(scheduled_departures, 1) AS scheduled_departures) FROM original",
                 "query_results", "get_transit_stop_hourly", id="transit-outside-feed"),
    pytest.param("fact_transit_stop_hourly",
                 "SELECT * REPLACE (CASE WHEN service_date_jst = DATE '2026-05-04' AND hour_jst = 10 "
                 "THEN 2 ELSE scheduled_departures END AS scheduled_departures) FROM original",
                 "query_results", "get_transit_stop_hourly", id="missing-holiday-exceptions"),
    pytest.param("dim_location", "SELECT * FROM original UNION ALL SELECT * FROM original LIMIT 5",
                 "schema", "Duplicate natural primary key", id="duplicate-natural-key"),
    pytest.param("dim_location", "SELECT * REPLACE (longitude AS latitude, latitude AS longitude) FROM original",
                 "query_results", "list_locations", id="swapped-longitude-latitude"),
    pytest.param("gold_ripple_event_comparison",
                 "SELECT * REPLACE (CASE WHEN baseline_count = 0 THEN 0.0 ELSE delta_rate END AS delta_rate) FROM original",
                 "null_zero_and_finite", "Delta rate is undefined", id="zero-baseline-rate-zero"),
    pytest.param("gold_ripple_event_comparison",
                 "SELECT * REPLACE (CASE WHEN baseline_count = 0 THEN 'inf'::DOUBLE ELSE delta_rate END "
                 "AS delta_rate) FROM original", "null_zero_and_finite", "Non-finite value", id="zero-baseline-rate-inf"),
    pytest.param("fact_weather_hourly", "SELECT * REPLACE ('nan'::DOUBLE AS value) FROM original",
                 "null_zero_and_finite", "Non-finite value", id="weather-nan"),
    pytest.param("dim_event", "SELECT * EXCLUDE (venue_location_id) FROM original",
                 "schema", "venue_location_id", id="missing-column"),
    pytest.param("fact_pedestrian_hourly", "SELECT * REPLACE (passing_count::VARCHAR AS passing_count) FROM original",
                 "schema", "Incompatible Parquet physical schema", id="physical-type"),
    pytest.param("dim_dataset_provenance",
                 "SELECT * REPLACE (NULL::VARCHAR AS source_url, NULL::VARCHAR AS data_classification) FROM original",
                 "governance", "Missing provenance field", id="missing-provenance"),
    pytest.param("fact_weather_hourly", "SELECT * REPLACE (coalesce(value, 0.0) AS value) FROM original",
                 "null_zero_and_finite", "NULL differs from numeric zero", id="float-null-as-zero"),
])
def test_detects_data_and_schema_drift(local_snapshot, fabric_snapshot, tmp_path, table, sql, category, expected):
    snapshot = tmp_path / "changed"
    shutil.copytree(fabric_snapshot, snapshot)
    path = snapshot / FABRIC_MANIFEST
    manifest = read_json(path)
    rewrite(snapshot, manifest, table, sql)
    write_json(path, manifest)
    report = compare(local_snapshot, snapshot)
    assert not report.passed and not report.checks[category]
    assert any(diff.category == category and expected in f"{diff.path} {diff.message}" for diff in report.diffs)
    json.dumps(report.to_dict(), allow_nan=False)


@pytest.mark.parametrize(("mutation", "category", "expected"), [
    ("nullable", "schema", ".nullable"),
    ("spark_type", "schema", ".type"),
    ("timezone", "governance", ".timezone"),
    ("crs", "governance", ".crs"),
    ("classification", "governance", ".data_classification"),
    ("notes", "governance", ".notes"),
    ("hash", "governance", ".files"),
    ("table", "schema", "no Parquet"),
])
def test_manifest_and_delta_metadata_drift(local_snapshot, fabric_snapshot, tmp_path, mutation, category, expected):
    snapshot = tmp_path / "changed"
    shutil.copytree(fabric_snapshot, snapshot)
    path = snapshot / FABRIC_MANIFEST
    manifest = read_json(path)
    if mutation in {"nullable", "spark_type"}:
        delta = manifest["tables"]["fact_pedestrian_hourly"]["delta"]
        schema = json.loads(delta["schemaString"])
        count = next(field for field in schema["fields"] if field["name"] == "passing_count")
        if mutation == "nullable":
            count["nullable"] = False
        else:
            count["type"] = "integer"
        delta["schemaString"] = json.dumps(schema)
    if mutation == "timezone":
        manifest["timezone"] = "UTC"
    if mutation == "crs":
        manifest["crs"] = "EPSG:3857"
    if mutation == "classification":
        del manifest["data_classification"]
    if mutation == "notes":
        manifest["notes"] = []
    if mutation == "hash":
        part = manifest["tables"]["dim_location"]["files"]
        part[next(iter(part))] = "0" * 64
    if mutation == "table":
        shutil.rmtree(snapshot / "tables" / "dim_location")
    write_json(path, manifest)
    report = compare(local_snapshot, snapshot)
    assert not report.passed and not report.checks[category]
    assert any(expected in f"{diff.path} {diff.message}" for diff in report.diffs)


def test_negative_cli_exit_and_valid_json_report(local_snapshot, fabric_snapshot, tmp_path):
    snapshot = tmp_path / "changed"
    shutil.copytree(fabric_snapshot, snapshot)
    path = snapshot / FABRIC_MANIFEST
    manifest = read_json(path)
    rewrite(snapshot, manifest, "fact_pedestrian_hourly",
            "SELECT * REPLACE (coalesce(passing_count, 0) AS passing_count) FROM original")
    write_json(path, manifest)
    report_path = tmp_path / "failure-report.json"
    result = run_cli(local_snapshot, snapshot, report_path)
    assert result.returncode == 1, result.stderr
    report = read_json(report_path)
    assert json.loads(result.stdout) == report
    assert not report["passed"] and not report["checks"]["null_zero_and_finite"]
