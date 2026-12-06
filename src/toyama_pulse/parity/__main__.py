"""Compare a DuckDB Parquet snapshot with a materialized Fabric Lakehouse export."""
import argparse
import json
from pathlib import Path

from toyama_pulse.adapters.duckdb_local import DuckDBParquetAdapter
from toyama_pulse.adapters.fabric_snapshot import FabricLakehouseSnapshotAdapter

from .verifier import SCHEMA, ParityDiff, ParityReport, verify_parity


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--local", type=Path, required=True)
    parser.add_argument("--fabric", type=Path, required=True)
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    try:
        with DuckDBParquetAdapter(args.local) as local, FabricLakehouseSnapshotAdapter(args.fabric) as fabric:
            dates = set()
            events = set()
            for repo in (local, fabric):
                try:
                    dates.update(row["service_date_jst"] for row in repo.read_table("fact_transit_stop_hourly"))
                    events.update(row["event_id"] for row in repo.read_table("dim_event"))
                except (KeyError, OSError, ValueError):
                    # The verifier also inspects and reports unreadable tables.
                    continue
            report = verify_parity(local, fabric, target_dates=sorted(dates), event_ids=sorted(events))
    except (KeyError, OSError, TypeError, ValueError) as exc:
        report = ParityReport([ParityDiff(SCHEMA, "snapshot", str(exc))])
    payload = json.dumps(report.to_dict(), ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    print(payload, end="")
    if args.report:
        args.report.write_text(payload, encoding="utf-8")
    return 0 if report.passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
