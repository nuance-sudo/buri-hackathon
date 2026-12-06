"""Query a local analytical Parquet snapshot through the analytics port."""
from copy import deepcopy
from datetime import UTC, date
from pathlib import Path
from threading import RLock

from duckdb import Error as DuckDBError

from toyama_pulse.contracts.constants import JST, PEDESTRIAN_NOTE, RIPPLE_NOTE, TRANSIT_NOTE, WALKING_NOTE
from toyama_pulse.contracts.models import (
    AnalyticsResult, Event, EventSession, Location, PedestrianCount, PedestrianProfile, Provenance,
    RippleComparison, TramAccess, TransitHour, WeatherHour,
)
from toyama_pulse.contracts.schemas import TABLES

from .normalization import transit_slot
from .storage import LOCAL_MANIFEST, connect, read_json, sha256


def _relative_files(root, files):
    return [file.relative_to(root).as_posix() for file in files]


class DuckDBParquetAdapter:
    manifest_name = LOCAL_MANIFEST

    def __init__(self, directory: Path):
        self.directory = Path(directory).resolve()
        self._manifest = read_json(self.directory / self.manifest_name)
        self._db = connect()
        self._lock = RLock()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def close(self):
        with self._lock:
            self._db.close()

    @property
    def snapshot_metadata(self):
        return deepcopy({key: value for key, value in self._manifest.items() if key != "tables"})

    def _files(self):
        return {file.stem: [file] for file in sorted(self.directory.glob("*.parquet"))}

    def _execute(self, query, parameters):
        with self._lock:
            try:
                result = self._db.execute(query, parameters)
                names = [column[0] for column in result.description]
                return [dict(zip(names, row)) for row in result.fetchall()]
            except DuckDBError as exc:
                raise ValueError(str(exc)) from exc

    def _physical_part(self, file):
        path = str(file)
        rows = self._execute("""
            SELECT name, type, repetition_type, num_children, converted_type, logical_type
            FROM parquet_schema(?)
        """, [path])
        duckdb = self._execute("DESCRIBE SELECT * FROM read_parquet(?)", [path])
        row_count, = self._execute("SELECT sum(row_group_num_rows) AS n FROM ("
                                   "SELECT DISTINCT row_group_id, row_group_num_rows FROM parquet_metadata(?))",
                                   [path])
        return {
            "columns": duckdb,
            "parquet_schema": rows,
            "row_count": row_count["n"] or 0,
            "sha256": sha256(file),
        }

    def describe_tables(self):
        actual = self._files()
        declared = self._manifest.get("tables", {})
        result = {}
        for name in sorted(actual.keys() | declared.keys()):
            paths = actual.get(name, [])
            relative_paths = _relative_files(self.directory, paths)
            parts = {}
            for relative, path in zip(relative_paths, paths):
                try:
                    parts[relative] = self._physical_part(path)
                except (DuckDBError, RuntimeError, OSError, ValueError) as exc:
                    parts[relative] = {"error": str(exc)}
            result[name] = {"declared": declared.get(name), "parts": parts}
        return result

    def _select(self, table, filters=(), *, order_by=None):
        contract = TABLES[table]
        files = self._files().get(table, [])
        if not files:
            raise ValueError(f"Snapshot table {table} has no Parquet parts")
        predicates, params = [], []
        for column, op, value in filters:
            if value is not None:
                predicates.append(f"{column} {op} ?")
                params.append(value)
        where = f" WHERE {' AND '.join(predicates)}" if predicates else ""
        order = ", ".join(order_by or contract.primary_key)
        timestamps = [column.name for column in contract.columns if column.logical_type == "timestamp_jst"]
        # Fetch naive UTC values from DuckDB, then restore JST with the standard library.
        # DuckDB's Python TIMESTAMPTZ result conversion otherwise requires pytz.
        projections = ", ".join(f"({name} AT TIME ZONE 'UTC')::TIMESTAMP AS {name}" for name in timestamps)
        replace = f" REPLACE ({projections})" if timestamps else ""
        rows = self._execute(
            f"SELECT *{replace} FROM read_parquet(?){where} ORDER BY {order}",
            [[str(path) for path in files], *params],
        )
        for row in rows:
            for name in timestamps:
                if row[name] is not None:
                    row[name] = row[name].replace(tzinfo=UTC).astimezone(JST)
        return rows

    def read_table(self, name):
        return self._select(name)

    def get_provenance(self):
        return [Provenance(**row) for row in self.read_table("dim_dataset_provenance")]

    def _result(self, items, domains, notes=(), *, sourced=False):
        all_sources = self.get_provenance()
        if sourced and items:
            keys = {(item.source_id, item.dataset_version) for item in items}
            sources = [source for source in all_sources if (source.source_id, source.dataset_version) in keys]
            if len(sources) != len(keys):
                raise ValueError(f"Snapshot provenance missing for {keys - {(s.source_id, s.dataset_version) for s in sources}}")
        else:
            sources = [source for source in all_sources if source.domain in domains]
        classes = sorted({item.data_classification for item in items})
        classification = classes[0] if len(classes) == 1 else tuple(classes)
        if not classes:
            classification = self._manifest["data_classification"]
        snapshot_notes = self._manifest.get("notes", [])
        return AnalyticsResult(
            timezone=self._manifest["timezone"], crs=self._manifest["crs"], data_classification=classification,
            provenance=sources, notes=tuple(note for note in notes if note in snapshot_notes), items=items,
        )

    def list_locations(self, location_type=None, area_id=None):
        rows = self._select("dim_location", (("location_type", "=", location_type), ("area_id", "=", area_id)))
        return self._result([Location(**row) for row in rows], ("location",), sourced=True)

    def get_pedestrian_counts(self, location_id=None, date_from=None, date_to=None, hour_jst=None, core_hours_only=False):
        filters = [
            ("location_id", "=", location_id), ("observed_date_jst", ">=", date_from),
            ("observed_date_jst", "<=", date_to), ("hour_jst", "=", hour_jst),
            ("is_core_observation_hour", "=", True if core_hours_only else None),
        ]
        rows = self._select("fact_pedestrian_hourly", filters)
        return self._result([PedestrianCount(**row) for row in rows], ("pedestrian",), (PEDESTRIAN_NOTE,), sourced=True)

    def get_pedestrian_hourly_profile(self, location_id=None, core_hours_only=True):
        rows = self._select("gold_pedestrian_by_hour_dow", (
            ("location_id", "=", location_id),
            ("is_core_observation_hour", "=", True if core_hours_only else None),
        ))
        return self._result([PedestrianProfile(**row) for row in rows], ("pedestrian", "calendar"), (PEDESTRIAN_NOTE,))

    def get_transit_stop_hourly(self, target_date_jst, stop_id=None):
        day = date.fromisoformat(target_date_jst) if isinstance(target_date_jst, str) else target_date_jst
        filters = (("service_date_jst", "=", day), ("stop_id", "=", stop_id))
        rows = self._select("fact_transit_stop_hourly", filters)
        conditions = self._manifest["generation"]
        if not rows and day.isoformat() not in conditions["transit_target_dates"]:
            stops = self._select("dim_location", (("location_type", "=", "tram_stop"), ("location_id", "=", stop_id)))
            if stops and any(feed["start"] <= day.isoformat() <= feed["end"] for feed in conditions["transit_feeds"]):
                raise ValueError(f"Transit date {day} is within feed validity but was not materialized in this snapshot")
            catalog = next(
                p for p in self.get_provenance() if p.source_id == conditions["transit_catalog_source_id"]
            )
            rows = [transit_slot(day, row["location_id"], hour, None, set(), [], vars(catalog))
                    for row in stops for hour in range(24)]
        return self._result([TransitHour(**row) for row in rows], ("transit",), (TRANSIT_NOTE,), sourced=True)

    def get_weather_hourly(self, date_from=None, date_to=None, station_id=None, include_auxiliary=False):
        rows = self._select("fact_weather_hourly", (
            ("observed_date_jst", ">=", date_from), ("observed_date_jst", "<=", date_to),
            ("station_id", "=", station_id), ("is_primary_source", "=", None if include_auxiliary else True),
        ))
        return self._result([WeatherHour(**row) for row in rows], ("weather",), sourced=True)

    def list_events(self, date_from=None, date_to=None):
        sessions = {}
        for row in self._select("dim_event_session", (
            ("session_date_jst", ">=", date_from), ("session_date_jst", "<=", date_to),
        )):
            sessions.setdefault(row.pop("event_id"), []).append(EventSession(**row))
        events = [Event(**row, sessions=sessions[row["event_id"]]) for row in self.read_table("dim_event")
                  if row["event_id"] in sessions]
        return self._result(events, ("event",), sourced=True)

    def get_location_tram_access(self, camera_location_id=None, max_distance_meters=None):
        rows = self._select("gold_location_tram_access", (
            ("camera_location_id", "=", camera_location_id), ("distance_meters", "<=", max_distance_meters),
        ), order_by=("camera_location_id", "distance_rank", "stop_location_id"))
        return self._result([TramAccess(**row) for row in rows], ("location",), (WALKING_NOTE, TRANSIT_NOTE))

    def get_ripple_comparison(self, event_id, require_weather_match=False):
        rows = self._select("gold_ripple_event_comparison", (
            ("event_id", "=", event_id), ("weather_matched", "=", True if require_weather_match else None),
        ))
        return self._result([RippleComparison(**row) for row in rows], ("pedestrian", "event", "weather", "calendar"),
                            (PEDESTRIAN_NOTE, RIPPLE_NOTE))
