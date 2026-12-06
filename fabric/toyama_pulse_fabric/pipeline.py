"""Stage 1 CLI and the four entry points used by the Fabric notebooks."""
import argparse
import json
from datetime import datetime
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo

from .contracts import Contracts, State, read_json
from .export import export_geojson, snapshot_metadata
from .gold import aggregate
from .ingest import BronzeBatch, digest, ingest, segment, write_json
from .transform import transform

PIPELINE_VERSION = "1.0.0"
RESULT = "_pipeline_run_result.json"
STAGES = ("bronze", "silver", "gold", "export")
DEFAULT_SOURCE = "data/fixtures/synthetic/lakehouse"


def now():
    return datetime.now(ZoneInfo("Asia/Tokyo")).isoformat(timespec="microseconds")


def run_result(run_id, mode):
    return dict(run_id=run_id, pipeline_version=PIPELINE_VERSION, mode=mode, status="running",
                started_at_jst=now(), finished_at_jst=None, source_versions={}, bronze_receipt_count=0,
                tables={}, geojson_files={}, errors=[])


def failed(result, error, stage):
    result["status"], result["finished_at_jst"] = "failed", now()
    result["errors"].append(dict(stage=stage, type=type(error).__name__, message=str(error)))


def run_local(source, contract_dir, output, repeat, include_auxiliary):
    output = Path(output)
    result = run_result(uuid4().hex, "local_stage1")
    stage = "contracts"
    try:
        contracts = Contracts(contract_dir)
        state = State(contracts)
        versions = dict.fromkeys(contracts.tables, -1)
        result["iterations"] = []
        for iteration in range(1, repeat + 1):
            stage = "bronze"
            batch = ingest(source, output / "bronze", contracts, include_auxiliary=include_auxiliary)
            result["source_versions"] = {key: val["dataset_version"] for key, val in batch.index["sources"].items()}
            changed = {"bronze_receipt": state.merge("bronze_receipt", batch.index["receipts"])}
            result["bronze_receipt_count"] = len(state.rows("bronze_receipt"))
            stage = "silver"
            silver, generation = transform(batch, contracts)
            for name, rows in silver.items():
                changed[name] = state.merge(name, rows)
            stage = "gold"
            gold = aggregate({name: state.rows(name) for name in silver}, generation, contracts)
            for name, rows in gold.items():
                changed[name] = state.merge(name, rows)
            for name, change in changed.items():
                versions[name] += int(change or versions[name] < 0)
            counts = {name: len(state.rows(name)) for name in contracts.tables}
            duplicate_count = sum(
                len(state.rows(name)) - len(contracts.tables[name].unique(state.rows(name)))
                for name in state.tables
            )
            if duplicate_count or (iteration > 1 and (any(changed.values()) or counts != result["iterations"][0]["row_counts"])):
                raise ValueError(f"Idempotency check failed on iteration {iteration}")
            result["iterations"].append(dict(iteration=iteration, row_counts=counts, duplicate_count=duplicate_count))
        stage = "export"
        rows = {name: state.rows(name) for name in contracts.tables if name != "bronze_receipt"}
        meta = snapshot_metadata(contracts, rows, generation)
        bronze = state.rows("bronze_receipt")
        result["tables"] = {
            name: dict(row_count=len(value), delta_version=versions[name]) for name, value in rows.items()
        }
        result["geojson_files"] = export_geojson(output, rows, meta)
        write_json(output / "bronze_receipt.json", bronze)
        write_json(output / "tables.json", dict(meta, tables=rows, bronze_receipt=bronze, delta_version=versions))
        result["status"], result["finished_at_jst"] = "succeeded", now()
    except Exception as error:
        failed(result, error, stage)
        raise
    finally:
        write_json(output / RESULT, result)
    return result


def run_fabric_stage(stage, spark, *, source, contracts_dir, bronze_root, output, run_id,
                     include_auxiliary=False, sql_directory=None):
    from .spark_runtime import SparkRuntime

    if stage not in STAGES:
        raise ValueError(f"Unexpected Fabric stage: {stage}")
    segment(run_id)
    output, bronze_root = Path(output), Path(bronze_root)
    result_path = output / RESULT
    context_path = output / "_pipeline_context.json"
    result = read_json(result_path) if result_path.exists() else run_result(run_id, "fabric_spark")
    if result["run_id"] != run_id or result["mode"] != "fabric_spark":
        raise ValueError(f"Output directory is already used by run {result['run_id']}")
    if stage == "bronze":
        result = run_result(run_id, "fabric_spark")
    else:
        result.update(status="running", finished_at_jst=None, errors=[])
    runtime = None
    try:
        contracts = Contracts(contracts_dir)
        runtime = SparkRuntime(spark, contracts)
        if stage == "bronze":
            batch = ingest(source, bronze_root, contracts, include_auxiliary=include_auxiliary)
            result["source_versions"] = {key: val["dataset_version"] for key, val in batch.index["sources"].items()}
            result["bronze_receipt_count"] = len(batch.index["receipts"])
            runtime.merge_rows("bronze_receipt", batch.index["receipts"])
            version = digest(json.dumps(result["source_versions"], sort_keys=True).encode())
            write_json(context_path, dict(batch=batch.index, input_version=version, completed_stage=stage))
        else:
            context = read_json(context_path)
            completed = STAGES.index(context["completed_stage"])
            if STAGES.index(stage) - 1 > completed:
                raise ValueError(f"Prerequisite stage has not completed for {stage}")
            version = context["input_version"]
            if stage == "silver":
                batch = BronzeBatch(bronze_root, context["batch"])
                rows, generation = transform(batch, contracts)
                versions = {name: runtime.merge_rows(name, records, input_version=version) for name, records in rows.items()}
                runtime.require_versions(versions)
                context.update(generation=generation, versions=versions)
            elif stage == "gold":
                silver_versions = {name: context["versions"][name] for name in contracts.layer("silver")}
                runtime.require_versions(silver_versions)
                gold_versions = runtime.merge_gold(context["generation"], version, sql_directory)
                context["versions"] = dict(silver_versions, **gold_versions)
                runtime.require_versions(context["versions"])
            else:
                result["tables"], result["geojson_files"] = runtime.export(
                    output, context["generation"], context["versions"],
                )
            context["completed_stage"] = stage
            write_json(context_path, context)
        result["status"] = "succeeded" if stage == "export" else "running"
        result["finished_at_jst"] = now() if stage == "export" else None
        runtime.log(result)
    except Exception as error:
        failed(result, error, stage)
        if runtime:
            try:
                runtime.log(result)
            except Exception as log_error:
                error.add_note(f"Also failed to write pipeline_run_log: {log_error}")
        raise
    finally:
        write_json(result_path, result)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", default=DEFAULT_SOURCE)
    parser.add_argument("--contracts", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--mode", choices=("local_stage1", "fabric_spark"), default="local_stage1")
    parser.add_argument("--include-auxiliary", action="store_true")
    args = parser.parse_args()
    if args.repeat < 1:
        parser.error("--repeat must be positive")
    if args.mode == "local_stage1":
        result = run_local(args.source, args.contracts, args.out, args.repeat, args.include_auxiliary)
    else:
        run_id = uuid4().hex
        try:
            from pyspark.sql import SparkSession

            spark = SparkSession.builder.getOrCreate()
        except Exception as error:
            result = run_result(run_id, "fabric_spark")
            failed(result, error, "spark_start")
            write_json(Path(args.out) / RESULT, result)
            raise
        for _ in range(args.repeat):
            for stage in STAGES:
                result = run_fabric_stage(stage, spark, source=args.source, contracts_dir=args.contracts,
                                          bronze_root=Path(args.out) / "bronze", output=args.out, run_id=run_id,
                                          include_auxiliary=args.include_auxiliary)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
