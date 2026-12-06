"""Fabric-only Spark and Delta operations. Imports of PySpark stay inside this module's methods."""
import json
from datetime import date, datetime
from pathlib import Path
from uuid import uuid4

from .export import export_geojson, snapshot_metadata
from .gold import HOUR_MART, sql_template
from .ingest import file_digest, write_json

MANIFEST = "_fabric_export_manifest.json"
SCOPE_PREFIX = "toyama-pulse-input:"


def typed_value(value, logical):
    if value is None:
        return None
    if logical == "date":
        return date.fromisoformat(value)
    if logical == "timestamp_jst":
        return datetime.fromisoformat(value)
    if logical == "double":
        return float(value)
    return value


class SparkRuntime:
    def __init__(self, spark, contracts):
        self.spark, self.contracts = spark, contracts
        spark.conf.set("spark.sql.session.timeZone", contracts.timezone)
        spark.conf.set("spark.sql.parquet.outputTimestampType", "TIMESTAMP_MICROS")

    def dataframe(self, name, rows):
        from pyspark.sql.types import StructType

        contract = self.contracts.tables[name]
        records = contract.unique(rows).values()
        return self.spark.createDataFrame([
            tuple(typed_value(row[column["name"]], column["logical_type"]) for column in contract.columns)
            for row in records
        ], StructType.fromJson(contract.spark))

    def history(self, table):
        return self.spark.sql(f"DESCRIBE HISTORY {table} LIMIT 1").first()

    def require_versions(self, versions):
        for table, version in versions.items():
            if self.history(table).version != version:
                raise ValueError(f"{table} was updated by another writer during this run")

    def merge(self, name, frame, *, input_version=None):
        from delta.tables import DeltaTable
        from pyspark.sql.types import StructType

        spark = self.spark
        contract = self.contracts.tables[name]
        schema = StructType.fromJson(contract.spark)
        expected = [(field.name, field.dataType) for field in schema.fields]
        if [(field.name, field.dataType) for field in frame.schema.fields] != expected:
            raise ValueError(f"Unexpected Spark output column order or type for {name}: {frame.schema.simpleString()}")
        (DeltaTable.createIfNotExists(spark).tableName(name).addColumns(schema).execute())
        view = f"_toyama_{uuid4().hex}"
        frame.createOrReplaceTempView(view)
        key = " AND ".join(f"t.`{field}` = s.`{field}`" for field in contract.key)
        same = " AND ".join(f"(t.`{field.name}` <=> s.`{field.name}`)" for field in schema)
        try:
            null_checks = " OR ".join(f"`{field.name}` IS NULL" for field in schema if not field.nullable)
            if spark.sql(f"SELECT 1 FROM {view} WHERE {null_checks} LIMIT 1").take(1):
                raise ValueError(f"Unexpected NULL for {name}")
            columns = ", ".join(f"`{field}`" for field in contract.key)
            if spark.sql(f"SELECT 1 FROM {view} GROUP BY {columns} HAVING count(*) > 1 LIMIT 1").take(1):
                raise ValueError(f"Duplicate natural key for {name}")
            previous = self.history(name).userMetadata or ""
            tag = SCOPE_PREFIX + input_version if input_version else None
            # Source-tagged analytical rows retain their own version. Derived rows use the input version.
            if name == "bronze_receipt" or (contract.layer == "silver" and "dataset_version" in frame.columns):
                scope = "t.source_id <=> s.source_id AND t.dataset_version <=> s.dataset_version"
            else:
                scope = "false" if tag and previous.startswith(SCOPE_PREFIX) and previous != tag else "true"
            if spark.sql(f"""
                SELECT 1 FROM {name} t JOIN {view} s ON {key}
                WHERE ({scope}) AND NOT ({same}) LIMIT 1
            """).take(1):
                raise ValueError(f"Conflicting source records for {name}")
            prune = "WHEN NOT MATCHED BY SOURCE THEN DELETE" if tag else ""
            config = "spark.databricks.delta.commitInfo.userMetadata"
            prior_config = spark.conf.get(config, None)
            try:
                if tag:
                    spark.conf.set(config, tag)
                spark.sql(f"""
                    MERGE INTO {name} t USING {view} s ON {key}
                    WHEN MATCHED AND ({scope}) AND NOT ({same}) THEN
                        UPDATE SET `{contract.key[0]}` = raise_error('Conflicting source records for {name}')
                    WHEN MATCHED AND NOT ({same}) THEN UPDATE SET *
                    WHEN NOT MATCHED THEN INSERT *
                    {prune}
                """)
            finally:
                if tag and prior_config is not None:
                    spark.conf.set(config, prior_config)
                elif tag:
                    spark.conf.unset(config)
            return self.history(name).version
        finally:
            spark.catalog.dropTempView(view)

    def merge_rows(self, name, rows, *, input_version=None):
        return self.merge(name, self.dataframe(name, rows), input_version=input_version)

    def merge_gold(self, generation, input_version, sql_directory=None):
        order = (HOUR_MART, "gold_pedestrian_by_hour_dow", "gold_location_tram_access", "gold_ripple_event_comparison")
        params = dict(weather_source=generation["primary_weather_source_id"],
                      weather_station=generation["primary_weather_station_id"])
        versions = {}
        for name in order:
            query = sql_template(name, sql_directory)
            args = {}
            if name == HOUR_MART:
                weather, query = query.split(";\n", 1)
                self.spark.sql(weather, args=params).createOrReplaceTempView("toyama_primary_weather")
                args = params
            elif name == "gold_ripple_event_comparison":
                args = {"ripple_note": self.contracts.notes[2]}
            frame = self.spark.sql(query, args=args)
            versions[name] = self.merge(name, frame, input_version=input_version)
        return versions

    def json_rows(self, name, frame=None):
        from pyspark.sql import functions as F

        contract = self.contracts.tables[name]
        if frame is None:
            frame = self.spark.table(name)
        # Collect serialized timestamps in session JST, independent of the driver's local timezone.
        columns = [
            F.date_format(F.col(c["name"]), "yyyy-MM-dd'T'HH:mm:ss.SSSSSSXXX").alias(c["name"])
            if c["logical_type"] == "timestamp_jst" else F.col(c["name"])
            for c in contract.columns
        ]
        result = []
        for record in frame.select(*columns).orderBy(*contract.key).toLocalIterator():
            row = record.asDict()
            for column in contract.columns:
                key = column["name"]
                if column["logical_type"] == "date" and row[key] is not None:
                    row[key] = row[key].isoformat()
                if column["logical_type"] == "timestamp_jst" and row[key] is not None:
                    row[key] = row[key].replace(".000000+09:00", "+09:00")
            result.append(contract.canonical(row))
        return result

    def export(self, output, generation, versions):
        from pyspark.sql.types import StructType

        output = Path(output)
        (output / MANIFEST).unlink(missing_ok=True)
        rows, tables, counts = {}, {}, {}
        for layer in ("silver", "gold"):
            for name in self.contracts.layer(layer):
                contract = self.contracts.tables[name]
                version = versions[name]
                frame = self.spark.sql(f"SELECT * FROM {name} VERSION AS OF {version}")
                schema_string = frame.schema.json()
                expected = StructType.fromJson(contract.spark)
                if frame.schema != expected:
                    raise ValueError(f"Delta schema differs from exported contract for {name}: {schema_string}")
                count = frame.count()
                if name in ("dim_location", "dim_dataset_provenance", "fact_pedestrian_hourly", "gold_location_tram_access"):
                    rows[name] = self.json_rows(name, frame)
                folder = Path("tables") / name
                path = output / folder
                # The driver filesystem mount is for Python IO. Spark uses the Lakehouse Files path.
                target = str(path)
                if target.startswith("/lakehouse/default/Files/"):
                    target = target.removeprefix("/lakehouse/default/")
                frame.repartition(min(2, max(1, count)), *contract.key).write.mode("overwrite").parquet(target)
                files = {str(file.relative_to(output)): file_digest(file) for file in sorted(path.glob("part-*.parquet"))}
                if not files:
                    raise ValueError(f"No Parquet parts were written for {name}")
                tables[name] = dict(layer=layer, primary_key=contract.key, columns=contract.columns,
                                    row_count=count, files=files, delta=dict(version=version, schemaString=schema_string))
                counts[name] = dict(row_count=count, delta_version=version)
        meta = snapshot_metadata(self.contracts, rows, generation)
        geojson = export_geojson(output, rows, meta)
        files = {path: entry["sha256"] for path, entry in geojson.items()}
        write_json(output / MANIFEST, dict(meta, format="fabric-lakehouse-parquet", tables=tables, files=files))
        return counts, geojson

    def log(self, result):
        self.spark.sql("""
            CREATE TABLE IF NOT EXISTS pipeline_run_log (
                run_id STRING, pipeline_version STRING, mode STRING, status STRING,
                started_at_jst TIMESTAMP, finished_at_jst TIMESTAMP, result_json STRING
            ) USING DELTA
        """)
        self.spark.sql("""
            MERGE INTO pipeline_run_log t
            USING (SELECT :run_id AS run_id, :pipeline_version AS pipeline_version, :mode AS mode,
                :status AS status, CAST(:start AS TIMESTAMP) AS started_at_jst,
                CAST(:finish AS TIMESTAMP) AS finished_at_jst, :result AS result_json) s
            ON t.run_id = s.run_id
            WHEN MATCHED THEN UPDATE SET *
            WHEN NOT MATCHED THEN INSERT *
        """, args=dict(run_id=result["run_id"], pipeline_version=result["pipeline_version"],
                       mode=result["mode"], status=result["status"], start=result["started_at_jst"],
                       finish=result["finished_at_jst"], result=json.dumps(result, ensure_ascii=False)))
