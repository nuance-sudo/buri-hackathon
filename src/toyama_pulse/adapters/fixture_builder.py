"""Build the checked-in anonymous text inputs into repeatable analytical snapshots."""
import argparse
from collections import defaultdict
from datetime import date, datetime
import hashlib
import json
from itertools import batched
from pathlib import Path
from tempfile import TemporaryDirectory

import duckdb

from toyama_pulse.contracts.constants import CORE_HOURS, CRS, GOVERNANCE_NOTES, SCHEMA_VERSION, TIMEZONE, hour_start
from toyama_pulse.contracts.enums import DataClassification, LocationType
from toyama_pulse.contracts.schemas import TABLES

from .marts import populate_marts
from .normalization import Feed, auxiliary_weather, event_rows, parse_pedestrian, pedigree, primary_weather, transit_hours
from .storage import FABRIC_MANIFEST, LOCAL_MANIFEST, connect, copy_parquet, read_json, sha256, write_json

DEFAULT_SOURCE = Path(__file__).resolve().parents[3] / "data/fixtures/synthetic/lakehouse"


def _provenance(root, sources, inventories):
    for source_id, info in sources.items():
        if info["data_classification"] != DataClassification.SYNTHETIC_FIXTURE:
            raise ValueError(f"Fixture build requires synthetic classification: {source_id}")
        inventory = [
            (path, sha256(root / path) if exists else None)
            for path, exists in sorted(inventories[source_id].items())
        ]
        yield {
            **info, "source_id": source_id, "fetched_at_jst": datetime.fromisoformat(info["fetched_at_jst"]),
            "license_note": "Anonymous synthetic test data",
            "attribution_text": info["source_name"],
            "content_sha256": hashlib.sha256(json.dumps(inventory, ensure_ascii=False).encode()).hexdigest(),
            "notes": "Hash of sorted input paths and SHA-256 digests; null denotes a missing original.",
        }


def _silver_rows(root):
    sources = read_json(root / "sources.json")
    calendar = read_json(root / "calendar.json")
    weather = read_json(root / "weather/config.json")
    catalog = read_json(root / "transit/catalog.json")
    receipts = read_json(root / "pedestrian/receipts.json")
    inventories = defaultdict(dict, {
        "locations": {"locations.json": True}, "clock": {"calendar.json": True},
        "schedule-catalog": {"transit/catalog.json": True}, "events": {"events.json": True},
        "weather-primary": {"weather/primary.csv": True, "weather/config.json": True},
        "weather-auxiliary": {"weather/auxiliary.csv": True, "weather/config.json": True},
    })
    for receipt in receipts:
        status = receipt["http_status"]
        if status not in (200, 404):
            raise ValueError(f"Unsupported pedestrian acquisition status: {status}")
        path = receipt["path"]
        if path in inventories["passages"] and inventories["passages"][path] != (status == 200):
            raise ValueError(f"Conflicting acquisition receipt for {path}")
        inventories["passages"][path] = status == 200
    for entry in catalog["feeds"]:
        for path in (root / "transit" / entry["directory"]).glob("*.txt"):
            inventories[entry["source_id"]][path.relative_to(root).as_posix()] = True
    provenance = {row["source_id"]: row for row in _provenance(root, sources, inventories)}
    locations = {
        row["location_id"]: {**row, **pedigree(provenance["locations"])}
        for row in read_json(root / "locations.json")
    }
    pedestrian = []
    for receipt in receipts:
        path = root / receipt["path"] if receipt["http_status"] == 200 else None
        pedestrian.extend(parse_pedestrian(
            path, day=date.fromisoformat(receipt["date_jst"]),
            location=locations[receipt["location_id"]], provenance=provenance["passages"],
        ))
    primary = list(primary_weather(
        root / "weather/primary.csv", weather["station_id"], provenance[weather["primary_source_id"]],
    ))
    auxiliary = list(auxiliary_weather(
        root / "weather/auxiliary.csv", weather["auxiliary_station_id"],
        date.fromisoformat(weather["auxiliary_date_jst"]), provenance["weather-auxiliary"],
    ))
    feeds = [
        Feed.read(root / "transit" / entry["directory"], entry["uid"], provenance[entry["source_id"]])
        for entry in catalog["feeds"]
    ]
    days = sorted({date.fromisoformat(day) for day in calendar["dates"]})
    stops = {key: row for key, row in locations.items() if row["location_type"] == LocationType.TRAM_STOP}
    for feed in feeds:
        for stop in feed.stops:
            location = stops[stop["stop_id"]]
            if (location["longitude"], location["latitude"]) != (float(stop["stop_lon"]), float(stop["stop_lat"])):
                raise ValueError(f"Inconsistent fixture coordinates for {stop['stop_id']} in {feed.uid}")
    transit = list(transit_hours(feeds, days, stops, provenance["schedule-catalog"]))
    events = []
    sessions = []
    for event, children in event_rows(read_json(root / "events.json"), provenance["events"]):
        events.append(event)
        sessions.extend(children)
    date_dimension_days = set(days) | {row["observed_date_jst"] for row in primary + auxiliary + pedestrian}
    date_dimension_days.update(row["session_date_jst"] for row in sessions)
    date_dimension_days.update(row["baseline_date_jst"] for row in sessions if row["baseline_date_jst"])
    return {
        "dim_location": locations.values(),
        "dim_datetime_jst": _datetime_rows(sorted(date_dimension_days), set(calendar["national_holidays"])),
        "dim_dataset_provenance": provenance.values(),
        "fact_pedestrian_hourly": pedestrian,
        "fact_transit_stop_hourly": transit,
        "fact_weather_hourly": primary + auxiliary,
        "dim_event": events,
        "dim_event_session": sessions,
    }, {
        "source_format": "anonymous-text-fixture",
        "primary_weather_source_id": weather["primary_source_id"],
        "primary_weather_station_id": weather["station_id"],
        "transit_target_dates": [day.isoformat() for day in days],
        "transit_catalog_source_id": "schedule-catalog",
        "calendar_source_id": "clock",
        "transit_feeds": [{
            "uid": feed.uid, "start": feed.start.isoformat(), "end": feed.end.isoformat(),
            "agency_names": list(feed.agency_names),
            "route_types": sorted({int(route["route_type"]) for route in feed.routes}),
        } for feed in feeds],
    }


def _datetime_rows(days, holidays):
    for day in days:
        weekend = day.weekday() >= 5
        holiday = day.isoformat() in holidays
        for hour in range(24):
            yield {
                "observed_at_jst": hour_start(day, hour), "date_jst": day, "hour_jst": hour,
                "day_of_week_iso": day.isoweekday(), "day_of_week_ja": "月火水木金土日"[day.weekday()],
                "is_weekend": weekend, "is_national_holiday": holiday,
                "calendar_day_type": "weekend_holiday" if holiday or weekend else "weekday",
                "is_core_observation_hour": hour in CORE_HOURS,
            }


def _create_table(db, table):
    columns = [
        f"{col.name} {col.duckdb_type}" + ("" if col.nullable else " NOT NULL")
        for col in table.columns
    ]
    columns.append(f"PRIMARY KEY ({', '.join(table.primary_key)})")
    db.execute(f"CREATE TABLE {table.name} ({', '.join(columns)})")


def _upsert(db, table, rows):
    names = tuple(col.name for col in table.columns)
    unique = {}
    for row in rows:
        if set(row) != set(names):
            raise ValueError(f"Unexpected fields for {table.name}: {sorted(set(row) ^ set(names))}")
        key = tuple(row[name] for name in table.primary_key)
        values = tuple(row[name] for name in names)
        if key in unique and unique[key] != values:
            raise ValueError(f"Conflicting source records for {table.name} {key}; resolve the source version first")
        unique[key] = values
    placeholders = "(" + ", ".join("?" for _ in names) + ")"
    for batch in batched(unique.values(), 64):
        values = ", ".join([placeholders] * len(batch))
        db.execute(f"INSERT OR REPLACE INTO {table.name} VALUES {values}",
                   [value for row in batch for value in row])


def _table_entry(table, paths, root, count):
    return {
        "layer": table.layer, "primary_key": list(table.primary_key),
        "columns": [column.metadata() for column in table.columns],
        "row_count": count, "files": {path.relative_to(root).as_posix(): sha256(path) for path in paths},
    }


def _publish(output, manifest_name, build):
    output = Path(output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=f".{output.name}-", dir=output.parent) as tmp:
        staging = Path(tmp) / "snapshot"
        staging.mkdir()
        manifest = build(staging)
        write_json(staging / manifest_name, manifest)
        try:
            staging.rename(output)
        except OSError:
            existing = output / manifest_name
            if not existing.is_file():
                raise
            if read_json(existing) != read_json(staging / manifest_name) or any(
                not (output / file).is_file() or sha256(output / file) != digest
                for table in manifest["tables"].values() for file, digest in table["files"].items()
            ):
                raise FileExistsError(f"{output} already contains a different or damaged snapshot") from None
    return output / manifest_name


def build_fixture(output_dir: Path, source_dir: Path = DEFAULT_SOURCE):
    rows, generation = _silver_rows(Path(source_dir))

    def build(staging):
        entries = {}
        with connect() as db:
            for name, table in TABLES.items():
                _create_table(db, table)
                if name in rows:
                    _upsert(db, table, rows[name])
            populate_marts(db, generation["primary_weather_source_id"], generation["primary_weather_station_id"])
            for name, table in TABLES.items():
                path = staging / f"{name}.parquet"
                copy_parquet(db, f"SELECT * FROM {name} ORDER BY {', '.join(table.primary_key)}", path)
                count, = db.execute(f"SELECT count(*) FROM {name}").fetchone()
                entries[name] = _table_entry(table, [path], staging, count)
        return {
            "format": "duckdb-parquet", "schema_version": SCHEMA_VERSION, "timezone": TIMEZONE, "crs": CRS,
            "data_classification": DataClassification.SYNTHETIC_FIXTURE, "notes": list(GOVERNANCE_NOTES),
            "generation": {**generation, "duckdb_version": duckdb.__version__}, "tables": entries,
        }

    return _publish(output_dir, LOCAL_MANIFEST, build)


def export_fabric_snapshot(local_dir: Path, output_dir: Path, *, parts: int = 2):
    """Emit a manifest bearing Delta-style schema/version metadata and split Parquet tables."""
    if parts < 1:
        raise ValueError("parts must be positive")
    local_dir = Path(local_dir).resolve()
    manifest = read_json(local_dir / LOCAL_MANIFEST)

    def build(staging):
        entries = {}
        with connect() as db:
            for name, table in TABLES.items():
                dest = staging / "tables" / name
                dest.mkdir(parents=True)
                source = local_dir / f"{name}.parquet"
                summary = manifest["tables"][name]
                if sha256(source) != summary["files"][source.name]:
                    raise ValueError(f"Local snapshot hash mismatch: {source}")
                db.read_parquet(str(source)).create_view(name)
                order_by = ", ".join(table.primary_key)
                snapshot_parts = min(parts, max(1, summary["row_count"]))
                paths = []
                for part in range(snapshot_parts):
                    path = dest / f"part-{part:05d}-snapshot.parquet"
                    copy_parquet(db, f"""
                        SELECT * EXCLUDE (_part_row) FROM (
                            SELECT *, row_number() OVER (ORDER BY {order_by}) - 1 AS _part_row FROM {name}
                        )
                        WHERE _part_row % {snapshot_parts} = {part}
                        ORDER BY {order_by}
                    """, path)
                    paths.append(path)
                entries[name] = {
                    **_table_entry(table, paths, staging, summary["row_count"]),
                    "delta": {"version": 0, "schemaString": json.dumps(table.spark_schema(), sort_keys=True)},
                }
        return {**manifest, "format": "fabric-lakehouse-parquet", "tables": entries}

    return _publish(output_dir, FABRIC_MANIFEST, build)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--fabric", type=Path, help="Optional independent output for a Fabric-shaped export")
    args = parser.parse_args()
    print(build_fixture(args.output, args.source))
    if args.fabric:
        print(export_fabric_snapshot(args.output, args.fabric))


if __name__ == "__main__":
    main()
