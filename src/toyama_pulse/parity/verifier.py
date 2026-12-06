"""Validate snapshot schemas, governance and analytical results."""
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from math import isclose, isfinite
import json
import re

from toyama_pulse.adapters.ports import InspectableSnapshot
from toyama_pulse.contracts.constants import CORE_HOURS, CRS, GOVERNANCE_NOTES, RIPPLE_NOTE, SCHEMA_VERSION, TIMEZONE
from toyama_pulse.contracts.enums import DataClassification
from toyama_pulse.contracts.schemas import TABLES

SCHEMA = "schema"
GOVERNANCE = "governance"
QUERIES = "query_results"
VALUES = "null_zero_and_finite"
DATA_ERRORS = (AttributeError, KeyError, OSError, StopIteration, TypeError, ValueError)


def _report_value(value):
    if isinstance(value, float) and not isfinite(value):
        return repr(value)
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    if isinstance(value, dict):
        return {key: _report_value(child) for key, child in value.items()}
    if isinstance(value, (list, tuple)):
        return [_report_value(child) for child in value]
    return value


@dataclass(frozen=True)
class ParityDiff:
    category: str
    path: str
    message: str
    local: object = None
    fabric: object = None

    def to_dict(self):
        return _report_value(vars(self))


@dataclass
class ParityReport:
    diffs: list[ParityDiff] = field(default_factory=list)

    @property
    def passed(self):
        return not self.diffs

    @property
    def checks(self):
        return {category: not any(diff.category == category for diff in self.diffs)
                for category in (SCHEMA, GOVERNANCE, QUERIES, VALUES)}

    def to_dict(self):
        return {"passed": self.passed, "checks": self.checks, "diffs": [diff.to_dict() for diff in self.diffs]}


def _different(report, category, path, local, fabric, tolerance=0):
    if isinstance(local, dict) and isinstance(fabric, dict):
        for name in sorted(local.keys() | fabric.keys()):
            nested_path = f"{path}.{name}"
            if name not in local or name not in fabric:
                report.diffs.append(ParityDiff(category, nested_path, "Missing field", local.get(name), fabric.get(name)))
            else:
                _different(report, category, nested_path, local[name], fabric[name], tolerance)
        return
    if isinstance(local, list) and isinstance(fabric, list) and len(local) == len(fabric):
        for index, (left, right) in enumerate(zip(local, fabric)):
            _different(report, category, f"{path}[{index}]", left, right, tolerance)
        return
    if type(local) is float or type(fabric) is float:
        if any(type(value) is float and not isfinite(value) for value in (local, fabric)):
            report.diffs.append(ParityDiff(VALUES, path, "Non-finite value", local, fabric))
            return
        if type(local) is type(fabric) is float and isclose(local, fabric, abs_tol=tolerance, rel_tol=0):
            return
    if (local is None) != (fabric is None) and any(
        type(value) in (int, float) and value == 0 for value in (local, fabric)
    ):
        report.diffs.append(ParityDiff(VALUES, path, "NULL differs from numeric zero", local, fabric))
    if type(local) is not type(fabric) or local != fabric:
        report.diffs.append(ParityDiff(category, path, "Values differ", local, fabric))


def _parquet_columns(nodes):
    """Walk a flat preorder Parquet schema, returning each top-level field and its subtree."""
    index = 1
    for _ in range(nodes[0]["num_children"]):
        start = index
        pending = 1
        while pending:
            pending += (nodes[index]["num_children"] or 0) - 1
            index += 1
        yield nodes[start:index]


def _physical_compatible(column, nodes):
    field = nodes[0]
    physical = field["type"]
    annotation = field["converted_type"]
    logical = field["logical_type"] or ""
    if column.nullable and field["repetition_type"] != "OPTIONAL":
        return False
    match column.logical_type:
        case "string" | "time_jst":
            return physical == "BYTE_ARRAY" and (annotation == "UTF8" or "StringType" in logical)
        case "integer" | "long" | "double" | "boolean":
            return physical == column.parquet_physical_type
        case "date":
            return physical == "INT32" and (annotation == "DATE" or "DateType" in logical)
        case "timestamp_jst":
            return physical == "INT64" and "isAdjustedToUTC=1" in logical and "MICROS=MicroSeconds()" in logical
        case "string_list":
            return (
                annotation == "LIST" and len(nodes) == 3 and nodes[1]["repetition_type"] == "REPEATED"
                and nodes[2]["type"] == "BYTE_ARRAY" and (
                    nodes[2]["converted_type"] == "UTF8" or "StringType" in (nodes[2]["logical_type"] or "")
                )
            )
    return False


def _check_part(report, table, file, physical):
    path = f"{table.name}.{file}"
    if "error" in physical:
        report.diffs.append(ParityDiff(SCHEMA, path, physical["error"]))
        return
    expected = [(col.name, col.duckdb_type) for col in table.columns]
    actual = [(col["column_name"], col["column_type"]) for col in physical["columns"]]
    _different(report, SCHEMA, path + ".duckdb", expected, actual)
    groups = list(_parquet_columns(physical["parquet_schema"]))
    for column, nodes in zip(table.columns, groups):
        if nodes[0]["name"] != column.name or not _physical_compatible(column, nodes):
            report.diffs.append(ParityDiff(SCHEMA, f"{path}.{column.name}", "Incompatible Parquet physical schema",
                                           column.parquet_physical_type, nodes))


def _delta_fields(schema):
    return [{key: field[key] for key in ("name", "type", "nullable")} for field in schema["fields"]]


def _check_descriptions(repo, label, report):
    descriptions = repo.describe_tables()
    _different(report, SCHEMA, f"{label}.tables", sorted(TABLES), sorted(descriptions))
    for name, table in TABLES.items():
        path = f"{label}.{name}"
        description = descriptions.get(name, {})
        declaration = description.get("declared")
        parts = description.get("parts", {})
        if not declaration or not parts:
            report.diffs.append(ParityDiff(SCHEMA, path, "Missing table declaration or Parquet parts"))
            continue
        _different(report, SCHEMA, path + ".layer", table.layer, declaration.get("layer"))
        _different(report, SCHEMA, path + ".primary_key", list(table.primary_key), declaration.get("primary_key"))
        expected = [column.metadata() for column in table.columns]
        declared_columns = declaration.get("columns")
        if isinstance(declared_columns, list) and all(isinstance(col, dict) for col in declared_columns):
            # Descriptions are editorial. Types and constraints are the physical contract.
            expected = [{key: value for key, value in col.items() if key != "description"} for col in expected]
            declared_columns = [{key: value for key, value in col.items() if key != "description"}
                                for col in declared_columns]
        _different(report, SCHEMA, path + ".columns", expected, declared_columns)
        if label == "fabric":
            try:
                delta = declaration["delta"]
                spark = json.loads(delta["schemaString"])
                if type(delta["version"]) is not int or delta["version"] < 0 or spark["type"] != "struct":
                    raise ValueError("Delta version and struct type are required")
                _different(report, SCHEMA, path + ".delta.schema", _delta_fields(table.spark_schema()),
                           _delta_fields(spark))
            except DATA_ERRORS as exc:
                report.diffs.append(ParityDiff(SCHEMA, path + ".delta", f"Invalid Delta schema metadata: {exc}"))
        _different(report, GOVERNANCE, path + ".files", declaration.get("files"),
                   {file: part.get("sha256") for file, part in parts.items()})
        _different(report, SCHEMA, path + ".row_count", declaration.get("row_count"),
                   sum(part.get("row_count", 0) for part in parts.values()))
        for file, part in parts.items():
            _check_part(report, table, label + "/" + file, part)


def _check_metadata(repo, label, report):
    metadata = repo.snapshot_metadata
    for key, value in {
        "format": "fabric-lakehouse-parquet" if label == "fabric" else "duckdb-parquet",
        "schema_version": SCHEMA_VERSION, "timezone": TIMEZONE, "crs": CRS, "notes": list(GOVERNANCE_NOTES),
    }.items():
        _different(report, GOVERNANCE, f"{label}.{key}", value, metadata.get(key))
    classifications = metadata.get("data_classification")
    if isinstance(classifications, str):
        classifications = [classifications]
    if not isinstance(classifications, list) or not classifications or any(
        value not in list(DataClassification) for value in classifications
    ):
        report.diffs.append(ParityDiff(GOVERNANCE, f"{label}.data_classification",
                                       "Missing or invalid snapshot classification", None, classifications))
    return metadata


def _row_invariants(report, table, row, label, key, provenance):
    def require(condition, message, field, category=VALUES):
        if not condition:
            report.diffs.append(ParityDiff(category, f"{label}.{table.name}{key}.{field}", message, None, row.get(field)))

    for col in table.columns:
        value = row.get(col.name)
        require(col.name in row, "Missing field", col.name, SCHEMA)
        if value is None:
            require(col.nullable, "NULL in required column", col.name, SCHEMA)
            continue
        if type(value) is float:
            require(isfinite(value), "Non-finite value", col.name)
        if col.logical_type == "string_list":
            require(all(isinstance(item, str) for item in value), "Non-string array element", col.name, SCHEMA)
        if col.enum is not None:
            category = GOVERNANCE if col.name == "data_classification" else VALUES
            require(value in list(col.enum), "Invalid enumerated value", col.name, category)
        if col.constant is not None:
            require(value == col.constant, "Contract constant differs", col.name, GOVERNANCE)
        if col.minimum is not None:
            require(isinstance(value, (int, float)) and value >= col.minimum, "Value below minimum", col.name)
        if col.maximum is not None:
            require(isinstance(value, (int, float)) and value <= col.maximum, "Value above maximum", col.name)
        if col.logical_type == "timestamp_jst":
            require(isinstance(value, datetime) and value.utcoffset() == timedelta(hours=9),
                    "Timestamp must use JST", col.name, GOVERNANCE)

    if table.allowed_classifications:
        require(row.get("data_classification") in table.allowed_classifications,
                "Classification is invalid for this table", "data_classification", GOVERNANCE)
    if table.name == "dim_dataset_provenance":
        for name in ("source_name", "source_url", "source_id", "dataset_version", "attribution_text", "license_note"):
            require(bool(row.get(name)), "Missing provenance field", name, GOVERNANCE)
        require(bool(re.fullmatch(r"[0-9a-f]{64}", row.get("content_sha256") or "")),
                "Missing or invalid SHA-256", "content_sha256", GOVERNANCE)
    elif "source_id" in row and "dataset_version" in row:
        source = provenance.get((row["source_id"], row["dataset_version"]))
        require(source is not None, "Provenance reference is missing", "source_id", GOVERNANCE)
        if source is not None:
            require(row.get("data_classification") == source.get("data_classification"),
                    "Classification differs from source", "data_classification", GOVERNANCE)
            require(row.get("fetched_at_jst", row.get("source_fetched_at_jst")) == source.get("fetched_at_jst"),
                    "Acquisition timestamp differs from source", "fetched_at_jst", GOVERNANCE)

    observed = row.get("observed_at_jst")
    day = next((row[name] for name in ("observed_date_jst", "service_date_jst", "date_jst") if name in row), None)
    if isinstance(observed, datetime) and day is not None:
        require(observed.date() == day and observed.hour == row.get("hour_jst")
                and observed.minute == observed.second == observed.microsecond == 0,
                "Timestamp does not align to its JST date and hour", "observed_at_jst", GOVERNANCE)
    if "is_core_observation_hour" in row:
        require(row["is_core_observation_hour"] == (row.get("hour_jst") in CORE_HOURS),
                "Core hours must be 05 through 23", "is_core_observation_hour")
    if table.name == "fact_transit_stop_hourly":
        covered = row.get("validity_status") == "valid"
        for name in ("scheduled_departures", "feed_uid", "feed_version", "feed_start_date", "feed_end_date",
                     "route_ids", "active_service_ids"):
            require((row.get(name) is not None) == covered, "Transit coverage and presence disagree", name)
    if table.name == "gold_ripple_event_comparison":
        if row.get("baseline_count") in (None, 0):
            require(row.get("delta_rate") is None, "Delta rate is undefined at a zero or missing baseline", "delta_rate")
        require(row.get("causal_disclaimer") == RIPPLE_NOTE, "Missing causal disclaimer", "causal_disclaimer", GOVERNANCE)


def _index(report, table, rows, label, provenance):
    index = {}
    for row in rows:
        key = tuple(row.get(field) for field in table.primary_key)
        _row_invariants(report, table, row, label, key, provenance)
        if key in index:
            report.diffs.append(ParityDiff(SCHEMA, f"{label}.{table.name}{key}", "Duplicate natural primary key"))
        index[key] = row
    return index


def _check_tables(local_repo, fabric_repo, report, tolerance, metadata):
    repositories = {"local": local_repo, "fabric": fabric_repo}
    provenance = {label: {} for label in repositories}
    for name in ("dim_dataset_provenance", *(name for name in TABLES if name != "dim_dataset_provenance")):
        table = TABLES[name]
        by_side = {}
        for label, repository in repositories.items():
            try:
                by_side[label] = _index(report, table, repository.read_table(name), label, provenance[label])
                if metadata.get(label, {}).get("data_classification") == DataClassification.SYNTHETIC_FIXTURE:
                    for key, row in by_side[label].items():
                        if "data_classification" in row and row["data_classification"] != DataClassification.SYNTHETIC_FIXTURE:
                            report.diffs.append(ParityDiff(GOVERNANCE, f"{label}.{name}{key}.data_classification",
                                                           "Synthetic snapshot contains a non-synthetic row",
                                                           DataClassification.SYNTHETIC_FIXTURE, row["data_classification"]))
                if name == "dim_dataset_provenance":
                    provenance[label] = by_side[label]
            except DATA_ERRORS as exc:
                report.diffs.append(ParityDiff(SCHEMA, f"{label}.{name}", f"Cannot read or validate table: {exc}"))
        if len(by_side) != 2:
            continue
        local, fabric = by_side["local"], by_side["fabric"]
        category = GOVERNANCE if name == "dim_dataset_provenance" else QUERIES
        for key in sorted(local.keys() | fabric.keys(), key=str):
            path = f"table.{name}{key}"
            if key not in local or key not in fabric:
                report.diffs.append(ParityDiff(category, path, "Missing natural key", local.get(key), fabric.get(key)))
            else:
                _different(report, category, path, local[key], fabric[key], tolerance)


def _query_result(label, repository, method, args, kwargs, report):
    try:
        result = getattr(repository, method)(*args, **kwargs)
        if method == "get_provenance":
            return [source.to_dict() for source in result]
        return result.to_dict()
    except DATA_ERRORS as exc:
        report.diffs.append(ParityDiff(QUERIES, f"{label}.{method}", f"Cannot execute query: {exc}"))
        return None


def verify_parity(local_repo: InspectableSnapshot, fabric_repo: InspectableSnapshot, *,
                  target_dates, event_ids, float_tol=1e-6) -> ParityReport:
    if not isfinite(float_tol) or float_tol < 0:
        raise ValueError("float_tol must be a finite nonnegative number")
    report = ParityReport()
    metadata = {}
    for label, repo in (("local", local_repo), ("fabric", fabric_repo)):
        try:
            metadata[label] = _check_metadata(repo, label, report)
            _check_descriptions(repo, label, report)
        except DATA_ERRORS as exc:
            report.diffs.append(ParityDiff(SCHEMA, label, f"Cannot inspect snapshot: {exc}"))
    for key in ("data_classification", "timezone", "crs", "notes"):
        _different(report, GOVERNANCE, f"snapshot.{key}", metadata.get("local", {}).get(key),
                   metadata.get("fabric", {}).get(key))
    for key in ("primary_weather_source_id", "primary_weather_station_id", "calendar_source_id",
                "transit_catalog_source_id", "transit_feeds", "transit_target_dates"):
        _different(report, GOVERNANCE, f"snapshot.generation.{key}",
                   metadata.get("local", {}).get("generation", {}).get(key),
                   metadata.get("fabric", {}).get("generation", {}).get(key))
    _check_tables(local_repo, fabric_repo, report, float_tol, metadata)
    queries = [
        ("get_provenance", (), {}),
        ("list_locations", (), {}), ("get_pedestrian_counts", (), {}),
        ("get_pedestrian_hourly_profile", (), {}), ("get_pedestrian_hourly_profile", (), {"core_hours_only": False}),
        ("get_weather_hourly", (), {}), ("get_weather_hourly", (), {"include_auxiliary": True}),
        ("list_events", (), {}), ("get_location_tram_access", (), {}),
        *(("get_transit_stop_hourly", (day,), {}) for day in target_dates),
        *(("get_ripple_comparison", (event_id,), {"require_weather_match": matched})
          for event_id in event_ids for matched in (False, True)),
    ]
    for method, args, kwargs in queries:
        local = _query_result("local", local_repo, method, args, kwargs, report)
        fabric = _query_result("fabric", fabric_repo, method, args, kwargs, report)
        context = f"{method}{args}{kwargs}" if args or kwargs else method
        if local is not None and fabric is not None:
            _different(report, GOVERNANCE if method == "get_provenance" else QUERIES, context, local, fabric, float_tol)
    return report
