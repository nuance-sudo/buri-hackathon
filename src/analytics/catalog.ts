import { TABLES } from "../contracts/schemas.js";
import type { GenerationMetadata } from "../adapters/ports.js";
import { goldQueries } from "./queries.js";

const glueTypes = {
  integer: "int", long: "bigint", string: "string", date: "date", double: "double", boolean: "boolean",
  timestamp_jst: "timestamp", time_jst: "string", string_list: "array<string>",
};

// Use a new database and empty CTAS destinations for each run, including retries of failed runs.
export function analyticsPlan(bucket: string, version: string, generation: GenerationMetadata) {
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) || !/^[a-z0-9][a-z0-9_]{0,47}$/.test(version)) {
    throw new Error("Invalid analytics bucket or version");
  }
  const prefix = `s3://${bucket}`;
  const silver = Object.values(TABLES).filter(t => t.layer === "silver").map(table => ({
    Name: table.name, PartitionKeys: [], TableType: "EXTERNAL_TABLE", Parameters: { classification: "parquet", EXTERNAL: "TRUE" },
    StorageDescriptor: {
      Columns: table.columns.map(c => ({ Name: c.name, Type: glueTypes[c.logicalType] })),
      Location: `${prefix}/silver/${version}/${table.name}/`,
      InputFormat: "org.apache.hadoop.hive.ql.io.parquet.MapredParquetInputFormat",
      OutputFormat: "org.apache.hadoop.hive.ql.io.parquet.MapredParquetOutputFormat",
      SerdeInfo: { SerializationLibrary: "org.apache.hadoop.hive.ql.io.parquet.serde.ParquetHiveSerDe" },
    },
  }));
  const queries = goldQueries(generation.primary_weather_source_id, generation.primary_weather_station_id);
  const gold = Object.entries(queries).map(([name, query]) => ({
    name, sql: `CREATE TABLE ${name} WITH (format='PARQUET', external_location='${prefix}/gold/${version}/${name}/') AS\n${query}`,
  }));
  return { format: "toyama-analytics-plan-v1", bucket, version,
    database: `pulse_${version}`, results: `${prefix}/query-results/${version}/`, silver, gold };
}
