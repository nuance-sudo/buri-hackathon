from pathlib import Path
import re

from toyama_pulse.adapters.fixture_builder import DEFAULT_SOURCE
from toyama_pulse.contracts.constants import CRS, TIMEZONE
from toyama_pulse.contracts.enums import DataClassification
from toyama_pulse.contracts.schemas import BRONZE_RECEIPT, TABLES, TYPE_MAPPINGS, json_schema


def test_registry_covers_all_silver_and_gold_tables():
    assert len(TABLES) == 12
    assert sum(t.layer == "silver" for t in TABLES.values()) == 8
    assert sum(t.layer == "gold" for t in TABLES.values()) == 4
    for contract in [BRONZE_RECEIPT, *TABLES.values()]:
        columns = {column.name: column for column in contract.columns}
        assert len(columns) == len(contract.columns)
        assert contract.primary_key
        assert all(not columns[key].nullable for key in contract.primary_key)
        assert contract.classification_rule
        assert all(column.description and column.logical_type in TYPE_MAPPINGS for column in columns.values())
        schema = json_schema(contract.name)
        assert schema["x-primary-key"] == list(contract.primary_key)
        assert schema["x-timezone"] == TIMEZONE
        assert schema["x-crs"] == CRS
        assert list(schema["properties"]) == schema["required"] == list(columns)
        assert not schema["additionalProperties"]
    assert TABLES["fact_weather_hourly"].primary_key == (
        "source_id", "station_id", "observed_date_jst", "hour_jst", "metric_key",
    )
    assert TABLES["dim_event_session"].primary_key == ("event_id", "session_date_jst")


def test_cross_system_storage_types_and_json_schema():
    expected = {
        "string": ("VARCHAR", "BYTE_ARRAY (UTF8)", "string"),
        "integer": ("INTEGER", "INT32", "integer"),
        "long": ("BIGINT", "INT64", "long"),
        "double": ("DOUBLE", "DOUBLE", "double"),
        "boolean": ("BOOLEAN", "BOOLEAN", "boolean"),
        "date": ("DATE", "INT32 (DATE)", "date"),
        "timestamp_jst": ("TIMESTAMP WITH TIME ZONE", "INT64 (TIMESTAMP_MICROS, UTC)", "timestamp"),
        "time_jst": ("VARCHAR", "BYTE_ARRAY (UTF8)", "string"),
        "string_list": ("VARCHAR[]", "LIST<BYTE_ARRAY (UTF8)>", "array<string>"),
    }
    assert {name: (m.duckdb, m.parquet, m.spark) for name, m in TYPE_MAPPINGS.items()} == expected
    schema = json_schema("fact_pedestrian_hourly")["properties"]
    assert schema["passing_count"]["anyOf"][0]["minimum"] == 0
    assert schema["passing_count"]["anyOf"][1] == {"type": "null"}
    assert schema["observed_at_jst"]["format"] == "date-time"
    assert re.search(schema["observed_at_jst"]["pattern"], "2026-05-04T10:00:00+09:00")
    assert not re.search(schema["observed_at_jst"]["pattern"], "2026-05-04T01:00:00Z")
    assert schema["data_classification"]["enum"] == list(DataClassification)
    assert "coords" not in schema
    locations = json_schema("dim_location")["properties"]
    assert locations["crs"]["const"] == CRS
    assert locations["latitude"]["maximum"] == 90
    events = TABLES["dim_event"].spark_schema()
    nearby, = [field for field in events["fields"] if field["name"] == "nearby_camera_ids"]
    assert nearby["type"] == {"type": "array", "elementType": "string", "containsNull": False}
    assert nearby["nullable"] is False


def test_required_provenance_and_classification_in_contracts():
    common = {"source_id", "dataset_version", "fetched_at_jst", "data_classification"}
    for name in ("dim_location", "dim_dataset_provenance", "fact_pedestrian_hourly",
                 "fact_transit_stop_hourly", "fact_weather_hourly"):
        assert common <= set(json_schema(name)["required"])
    provenance = json_schema("dim_dataset_provenance")["required"]
    assert {"source_url", "license_note", "attribution_text", "content_sha256"} <= set(provenance)
    bronze = json_schema("bronze_receipt")["required"]
    assert {"object_path", "http_status", "encoding", "content_sha256", "ingestion_options"} <= set(bronze)


def test_integrated_source_fixture_is_anonymous():
    real_names = ("富山", "総曲輪", "西町", "市民プラザ", "グランドプラザ", "北陸銀行", "chitetsu", "137.21", "36.69")
    fixture = Path(DEFAULT_SOURCE)
    assert fixture.is_dir()
    for file in fixture.rglob("*"):
        if not file.is_file():
            continue
        cp932 = file.suffix == ".csv" and ("pedestrian" in file.parts or file.name == "auxiliary.csv")
        content = file.read_text(encoding="cp932" if cp932 else "utf-8")
        assert not any(value.lower() in content.lower() or value.lower() in file.name.lower() for value in real_names)
        assert set(re.findall(r"https?://([^/\s\"'<>]+)", content)) <= {"example.invalid"}
        assert "data/samples" not in content and "data/reference" not in content
        assert file.suffix != ".parquet"
