"""Check Glue external tables, Athena aggregates, and CTAS against synthetic data."""
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
import subprocess
from math import isclose
from pathlib import Path
import sys
import time

from smoke import emulator_session, require


def execute(athena, plan, sql):
    query = athena.start_query_execution(
        QueryString=sql, QueryExecutionContext={"Database": plan["database"]},
        ResultConfiguration={"OutputLocation": plan["results"]},
    )["QueryExecutionId"]
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        state = athena.get_query_execution(QueryExecutionId=query)["QueryExecution"]["Status"]
        if state["State"] == "SUCCEEDED":
            return query
        require(state["State"] in {"QUEUED", "RUNNING"}, str(state))
        time.sleep(0.2)
    raise TimeoutError(sql[:100])


def matches(value, expected, kind):
    if value is None or expected is None:
        return value is expected
    if kind == "timestamp_jst":
        return (datetime.fromisoformat(value).replace(tzinfo=timezone.utc)
                == datetime.fromisoformat(expected))
    if kind == "double":
        return isclose(float(value), expected, abs_tol=1e-8, rel_tol=0)
    if kind == "boolean":
        return value.lower() in ({"true", "1"} if expected else {"false", "0"})
    if kind == "string_list":
        return value in (json.dumps(expected), "[" + ", ".join(expected) + "]")
    return value == str(expected)


def compare(athena, plan, objects, name, table):
    order = ", ".join(table["primary_key"])
    query = execute(athena, plan, f"SELECT * FROM {name} ORDER BY {order}")
    result = athena.get_query_results(QueryExecutionId=query)
    require("NextToken" not in result, "Synthetic comparison exceeds one page")
    header, *rows = result["ResultSet"]["Rows"]
    columns = [field["VarCharValue"] for field in header["Data"]]
    require(columns == [c["name"] for c in table["columns"]], f"{name} column order differs: {columns}")
    reference = json.loads((objects / "snapshots/v1/tables" / f"{name}.json").read_text())
    require(len(rows) == len(reference) == table["row_count"], f"{name} row count differs")
    for index, (row, expected) in enumerate(zip(rows, reference, strict=True)):
        for field, column in zip(row["Data"], table["columns"], strict=True):
            key = column["name"]
            actual = field.get("VarCharValue")
            require(matches(actual, expected[key], column["logical_type"]),
                    f"{name}[{index}].{key}: {actual!r} != {expected[key]!r}")
    print(f"{name}: {len(rows)} rows matched")


def compare_aggregate(athena, plan, label, sql, expected):
    print(f"Athena {label}: expecting {expected}", flush=True)
    query = execute(athena, plan, sql)
    result = athena.get_query_results(QueryExecutionId=query)
    rows = result["ResultSet"]["Rows"]
    require("NextToken" not in result and len(rows) == 2, f"{label}: expected one result row")
    actual = tuple(field.get("VarCharValue") for field in rows[1]["Data"])
    require(actual == tuple(map(str, expected)), f"{label}: expected {expected}, got {actual}")
    print(f"Athena {label}: matched {actual}")


def verify_external_tables(s3, glue, athena, bucket, plan, objects):
    database = plan["database"]
    csv_prefix = "probe/csv/"
    s3.put_object(Bucket=bucket, Key=csv_prefix + "counts.csv", Body=b"SYN_CAM_01,5\nSYN_CAM_01,0\nSYN_CAM_02,8\n")
    csv_table = {
        "Name": "probe_passage_csv",
        "TableType": "EXTERNAL_TABLE",
        "Parameters": {"classification": "csv", "EXTERNAL": "TRUE"},
        "StorageDescriptor": {
            "Columns": [{"Name": "location_id", "Type": "string"}, {"Name": "passing_count", "Type": "bigint"}],
            "Location": f"s3://{bucket}/{csv_prefix}",
            "InputFormat": "org.apache.hadoop.mapred.TextInputFormat",
            "OutputFormat": "org.apache.hadoop.hive.ql.io.HiveIgnoreKeyTextOutputFormat",
            "SerdeInfo": {
                "SerializationLibrary": "org.apache.hadoop.hive.serde2.lazy.LazySimpleSerDe",
                "Parameters": {"field.delim": ",", "serialization.format": ","},
            },
        },
    }
    print("Glue CSV: creating EXTERNAL_TABLE probe_passage_csv", flush=True)
    glue.create_table(DatabaseName=database, TableInput=csv_table)
    parquet_table = next(table for table in plan["silver"] if table["Name"] == "fact_pedestrian_hourly")
    for table in (csv_table, parquet_table):
        name = table["Name"]
        registered = glue.get_table(DatabaseName=database, Name=name)["Table"]
        require(registered["TableType"] == "EXTERNAL_TABLE", f"{name}: expected an external table")
        for key in ("Columns", "Location", "InputFormat", "SerdeInfo"):
            require(registered["StorageDescriptor"][key] == table["StorageDescriptor"][key],
                    f"{name}: Glue metadata differs for {key}")
        print(f"Glue {table['Parameters']['classification']}: external table {name} metadata matched")

    compare_aggregate(athena, plan, "CSV simple COUNT/SUM",
                      "SELECT count(*), sum(passing_count) FROM probe_passage_csv", (3, 13))
    reference = json.loads((objects / "snapshots/v1/tables/fact_pedestrian_hourly.json").read_text())
    valid = [row["passing_count"] for row in reference if row["passing_count"] is not None]
    compare_aggregate(athena, plan, "Parquet simple COUNT/SUM",
                      "SELECT count(*), count(passing_count), sum(passing_count) FROM fact_pedestrian_hourly",
                      (len(reference), len(valid), sum(valid)))


def verify(client, bundle):
    plan = json.loads((bundle / "plan.json").read_text())
    objects = bundle / "objects"
    manifest = json.loads((objects / "runs/v1/manifest.json").read_text())
    s3, glue, athena = client("s3"), client("glue"), client("athena")
    bucket = "toyama-analytics"
    s3.create_bucket(Bucket=bucket)
    for file in (objects / "silver").rglob("*.parquet"):
        s3.put_object(Bucket=bucket, Key=str(file.relative_to(objects)), Body=file.read_bytes())
    glue.create_database(DatabaseInput={"Name": plan["database"]})
    print(f"Glue Parquet: creating {len(plan['silver'])} Silver external tables", flush=True)
    for table in plan["silver"]:
        glue.create_table(DatabaseName=plan["database"], TableInput=table)
    verify_external_tables(s3, glue, athena, bucket, plan, objects)
    print("Athena Parquet: running project Gold CTAS queries", flush=True)
    for gold in plan["gold"]:
        print(f"Athena Parquet CTAS: {gold['name']}", flush=True)
        execute(athena, plan, gold["sql"])
    delivery = (objects / "snapshots/v1/delivery-manifest.json").read_bytes()
    entries = json.loads(delivery)["tables"]
    require(len(entries) == 12 and entries.keys() == manifest["tables"].keys(), "Incomplete analytics run")
    print("Athena Parquet: comparing Silver and Gold rows with the DuckDB reference", flush=True)
    for name, table in manifest["tables"].items():
        data = (objects / "snapshots/v1/tables" / f"{name}.json").read_bytes()
        require(sha256(data).hexdigest() == entries[name]["sha256"], f"Damaged {name}")
        compare(athena, plan, objects, name, table)
    return sha256(delivery).hexdigest()


if __name__ == "__main__":
    port, directory, bundle = sys.argv[1:]
    factory, _ = emulator_session(int(port), Path(directory))
    verified = verify(factory, Path(bundle))
    subprocess.run(["node", Path(__file__).with_name("publish.mjs"), port, directory, bundle, verified],
                   env={**os.environ, "NODE_EXTRA_CA_CERTS": str(Path(directory) / "ca.pem")}, check=True)
    current = factory("s3").get_object(Bucket="toyama-analytics", Key="snapshots/current.json")
    require(json.load(current["Body"])["version"] == "v1", "Unexpected published version")
    print("Published the verified synthetic version v1")
