"""Check the synthetic Glue catalog and Athena CTAS output against the Stage 1 bundle."""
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
    for table in plan["silver"]:
        glue.create_table(DatabaseName=plan["database"], TableInput=table)
    for gold in plan["gold"]:
        execute(athena, plan, gold["sql"])
    delivery = (objects / "snapshots/v1/delivery-manifest.json").read_bytes()
    entries = json.loads(delivery)["tables"]
    require(len(entries) == 12 and entries.keys() == manifest["tables"].keys(), "Incomplete analytics run")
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
