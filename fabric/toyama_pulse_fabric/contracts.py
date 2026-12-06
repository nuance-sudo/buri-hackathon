"""Load the v1 contract exported from the TypeScript registry."""
import json
import math
import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


@dataclass(frozen=True)
class Contract:
    name: str
    schema: dict
    spark: dict
    columns: list

    @property
    def key(self):
        return self.schema["x-primary-key"]

    @property
    def layer(self):
        return self.schema["x-layer"]

    def canonical(self, row):
        if row.keys() != self.schema["properties"].keys():
            raise ValueError(f"{self.name}: unexpected columns {sorted(row)}")
        normalized = {}
        for column in self.columns:
            name, logical = column["name"], column["logical_type"]
            value = row[name]
            spec = self.schema["properties"][name]
            if column["nullable"]:
                if value is None:
                    normalized[name] = None
                    continue
                spec = spec["anyOf"][0]
            if not valid_cell(value, logical, spec):
                raise ValueError(f"{self.name}.{name}: invalid {logical} value {value!r}")
            normalized[name] = value
        allowed = self.schema["x-allowed-classifications"]
        if allowed and row["data_classification"] not in allowed:
            raise ValueError(f"{self.name}: invalid data classification {row['data_classification']}")
        return normalized

    def unique(self, rows):
        indexed = {}
        for row in rows:
            row = self.canonical(row)
            key = tuple(row[name] for name in self.key)
            if key in indexed and indexed[key] != row:
                raise ValueError(f"Conflicting source records for {self.name} {key}")
            indexed[key] = row
        return indexed


def valid_cell(value, logical, spec):
    if logical in {"integer", "long"}:
        lower, upper = (-(2**31), 2**31 - 1) if logical == "integer" else (-(2**53) + 1, 2**53 - 1)
        valid = type(value) is int and lower <= value <= upper
    elif logical == "double":
        valid = type(value) in {int, float} and math.isfinite(value)
    elif logical == "boolean":
        valid = type(value) is bool
    elif logical == "string_list":
        valid = isinstance(value, list) and all(isinstance(item, str) for item in value)
    else:
        valid = isinstance(value, str)
    if not valid:
        return False
    try:
        if logical == "date" and date.fromisoformat(value).isoformat() != value:
            return False
        if logical == "timestamp_jst" and (
            not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+09:00", value)
            or datetime.fromisoformat(value).utcoffset() != timedelta(hours=9)
        ):
            return False
    except ValueError:
        return False
    return (
        ("pattern" not in spec or re.search(spec["pattern"], value) is not None)
        and ("enum" not in spec or value in spec["enum"])
        and ("minimum" not in spec or value >= spec["minimum"])
        and ("maximum" not in spec or value <= spec["maximum"])
        and ("const" not in spec or value == spec["const"])
    )


class Contracts:
    def __init__(self, path):
        root = Path(path)
        mappings = read_json(root / "type-mappings.json")
        self.tables = {}
        schemas = {p.name.removesuffix(".schema.json") for p in root.glob("*.schema.json")}
        structs = {p.name.removesuffix(".spark.json") for p in root.glob("*.spark.json")}
        if schemas != structs:
            raise ValueError("JSON and Spark contract table sets differ")
        for name in sorted(schemas):
            schema = read_json(root / f"{name}.schema.json")
            spark = read_json(root / f"{name}.spark.json")
            properties = schema["properties"]
            fields = spark["fields"]
            key = schema["x-primary-key"]
            if (
                schema["title"] != name or schema["type"] != "object"
                or schema["additionalProperties"] is not False or spark["type"] != "struct"
                or list(properties) != schema["required"] or list(properties) != [f["name"] for f in fields]
                or not key or len(key) != len(set(key)) or not set(key) <= properties.keys()
            ):
                raise ValueError(f"{name}: inconsistent contract fields or natural key")
            columns = []
            for field in fields:
                column = field["name"]
                spec = properties[column]
                nullable = "anyOf" in spec
                if nullable:
                    spec, null_spec = spec["anyOf"]
                    if null_spec != {"type": "null"}:
                        raise ValueError(f"{name}.{column}: invalid nullable definition")
                if nullable is not field["nullable"] or (nullable and column in key):
                    raise ValueError(f"{name}.{column}: invalid nullability")
                spark_type = field["type"]
                if spark_type == {"type": "array", "elementType": "string", "containsNull": False}:
                    spark_type = "array<string>"
                    if spec["items"] != {"type": "string"}:
                        raise ValueError(f"{name}.{column}: invalid list elements")
                matches = [
                    (logical, mapping) for logical, mapping in mappings.items()
                    if mapping["spark"] == spark_type and mapping["jsonType"] == spec["type"]
                    and (mapping.get("jsonFormat") == spec.get("format")
                         or (logical == "time_jst" and "pattern" in spec))
                    and (logical != "string" or "pattern" not in spec)
                ]
                if len(matches) != 1 or ("enum" in spec and (
                    not spec["enum"] or len(set(spec["enum"])) != len(spec["enum"])
                    or not all(isinstance(item, str) for item in spec["enum"])
                )):
                    raise ValueError(f"{name}.{column}: inconsistent type or enum")
                logical, mapping = matches[0]
                columns.append(dict(name=column, logical_type=logical, duckdb_type=mapping["duckdb"],
                                    parquet_physical_type=mapping["parquet"], fabric_spark_type=spark_type,
                                    nullable=nullable, description=spec["description"]))
            self.tables[name] = Contract(name, schema, spark, columns)
        if (
            {layer: len(self.layer(layer)) for layer in ("bronze", "silver", "gold")}
            != {"bronze": 1, "silver": 8, "gold": 4} or len(self.tables) != 13
            or self.tables["bronze_receipt"].layer != "bronze"
        ):
            raise ValueError("Expected 1 Bronze, 8 Silver and 4 Gold contracts")
        bronze = self.tables["bronze_receipt"].schema
        self.classifications = bronze["properties"]["data_classification"]["enum"]
        for name, table in self.tables.items():
            for key in ("x-schema-version", "x-timezone", "x-crs", "x-governance-notes", "x-core-hours"):
                if table.schema[key] != bronze[key]:
                    raise ValueError(f"{name}: inconsistent {key}")
            if not set(table.schema["x-allowed-classifications"]) <= set(self.classifications):
                raise ValueError(f"{name}: unknown allowed classification")
        self.schema_version = bronze["x-schema-version"]
        self.timezone = bronze["x-timezone"]
        self.tz = ZoneInfo(self.timezone)
        self.crs = bronze["x-crs"]
        self.notes = bronze["x-governance-notes"]
        self.core_hours = set(bronze["x-core-hours"])
        self.labels = {
            (group, label): metric
            for group, label, metric in self.tables["fact_pedestrian_hourly"].schema["x-pedestrian-labels"]
        }

    def layer(self, layer):
        return [name for name, table in self.tables.items() if table.layer == layer]


class State:
    """Version-aware in-memory MERGE for the local verification loop."""

    def __init__(self, contracts):
        self.contracts = contracts
        self.tables = {name: {} for name in contracts.tables}

    def merge(self, name, rows):
        records = self.contracts.tables[name].unique(rows)
        existing = self.tables[name]
        for key, row in records.items():
            old = existing.get(key)
            if old is None or old == row:
                continue
            version = ("source_id", "dataset_version")
            if all(old.get(field) == row.get(field) for field in version):
                raise ValueError(f"Conflicting source records for {name} {key}")
        changed = any(existing.get(key) != row for key, row in records.items())
        existing.update(records)
        return changed

    def rows(self, name):
        records = self.tables[name]
        return [records[key] for key in sorted(records)]
