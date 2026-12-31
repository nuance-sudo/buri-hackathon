import type { SkyHour } from "../contracts/models.js";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync } from "fflate";
import type { DuckDBConnection } from "@duckdb/node-api";
import { primaryWeather } from "../adapters/normalization.js";
import { createTable, upsert } from "../adapters/parquet-writer.js";
import { sqlString, type Row } from "../adapters/storage.js";
import { TABLES } from "../contracts/schemas.js";
import { timestampJst } from "../passages/receipts.js";

const jma = "https://www.data.jma.go.jp/risk/obsdl/show/table";
const outlook =
  "https://api.open-meteo.com/v1/forecast?latitude=36.7&longitude=137.21&hourly=temperature_2m,precipitation,weather_code,sunshine_duration&timezone=Asia%2FTokyo&forecast_days=8";
const block = /^weather\/(\d{4}-\d\d-\d\d)_(\d{4}-\d\d-\d\d)\.csv$/;
const offset = (date: string, days: number) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
type Files = Record<string, Uint8Array>;

export function form(from: string, to: string) {
  const [a, b, c] = from.split("-").map(Number);
  const [x, y, z] = to.split("-").map(Number);
  return new URLSearchParams({
    stationNumList: '["s47607"]',
    aggrgPeriod: "9",
    interAnnualType: "1",
    elementNumList: JSON.stringify(["201", "101", "401", "503", "501", "605", "301", "703"].map((k) => [k, ""])),
    ymdList: JSON.stringify([a, x, b, y, c, z].map(String)),
    option: '{"list":["obs"],"nyear":0}',
    downloadFlag: "true",
    rmkFlag: "1",
    disconnectFlag: "1",
    youbiFlag: "0",
    fukenFlag: "0",
    kijiFlag: "0",
    csvFlag: "1",
    jikantaiFlag: "0",
    jikantaiList: "[]",
    ymdLiteral: "1",
  });
}

export function weekly(raw: string, today: string): SkyHour[] {
  const { hourly: h, hourly_units: u, utc_offset_seconds, latitude, longitude } = JSON.parse(raw);
  if (
    utc_offset_seconds !== 32400 ||
    !(Math.abs(latitude - 36.7) < 0.1 && Math.abs(longitude - 137.21) < 0.1) ||
    u.temperature_2m !== "°C" ||
    u.precipitation !== "mm" ||
    u.sunshine_duration !== "s" ||
    u.weather_code !== "wmo code"
  )
    throw Error("Unexpected forecast location or units");
  const number = (v: number | null, min: number, max: number) => {
    if (v !== null && (!Number.isFinite(v) || v < min || v > max)) throw Error("Invalid forecast value");
    return v;
  };
  const hours = Array.from({ length: 169 }, (_, i) =>
    new Date(Date.parse(today) + i * 3600000).toISOString().slice(0, 16),
  );
  if (hours.some((time, i) => h.time[i] !== time)) throw Error("Unexpected forecast hours");
  // Interval totals use the following timestamp, including next midnight.
  return hours.slice(0, -1).map((time, i) => ({
    time,
    temperature: number(h.temperature_2m[i], -100, 70),
    code: number(h.weather_code[i], 0, 99),
    rain: number(h.precipitation[i + 1], 0, 1000),
    sunshineSeconds: number(h.sunshine_duration[i + 1], 0, 3600),
  }));
}

function parseBlock(root: string, bytes: Uint8Array, from: string, to: string) {
  const path = join(root, "obsdl.csv");
  writeFileSync(path, bytes);
  const stamp = /：(\d{4})\/(\d+)\/(\d+) (\d+):(\d+):(\d+)/.exec(
    new TextDecoder("shift_jis").decode(bytes.slice(0, 100)),
  );
  if (!stamp) throw Error("Missing download time");
  const [, y, m, d, h, i, s] = stamp.map((v) => v.padStart(2, "0"));
  const hash = createHash("sha256").update(bytes).digest("hex");
  const identity = {
    source_id: "jma-obsdl-toyama",
    dataset_version: hash,
    data_classification: "observed",
    fetched_at_jst: timestampJst(y + "-" + m + "-" + d + "T" + h + ":" + i + ":" + s + "+09:00"),
  };
  const rows = primaryWeather(path, "47607", identity, "富山", true);
  const count = 24 * ((Date.parse(to) - Date.parse(from)) / 86400000 + 1);
  const seen = new Set<string>();
  for (const row of rows) {
    const instant = ["air_temperature_c", "weather_label", "snow_depth_cm"].includes(String(row.metric_key));
    const slot =
      (Date.parse(String(row.observed_at_jst)) - Date.parse(from + "T00:00:00+09:00")) / 3600000 - Number(instant);
    if (!(slot >= 0 && slot < count)) throw Error("Unexpected JMA date");
    seen.add(slot + ":" + row.metric_key);
  }
  if (rows.length !== count * 6 || seen.size !== rows.length) throw Error("Incomplete JMA observations");
  const provenance = {
    ...identity,
    domain: "weather",
    source_name: "富山地方気象台（47607）",
    source_url: jma,
    license_note: "公共データ利用規約第1.0版",
    attribution_text: "気象庁ホームページ（観測値を加工）",
    content_sha256: hash,
    notes: from + "〜" + to + " 富山 obsdl 時別値",
  };
  return { rows, provenance };
}

export async function prepareWeather(
  root: string,
  current: Uint8Array,
  today: string,
  seed: Uint8Array,
  request: typeof fetch = fetch,
) {
  const files: Files = unzipSync(current, { filter: ({ name }) => block.test(name) || name === "weather/week.json" });
  const through = offset(today, -1);
  const sources: Row[] = [];
  const rows: Row[] = [];
  let next = "2025-12-31";
  function append(bytes: Uint8Array, from: string, to: string) {
    if (next !== from || to > through) throw Error("Invalid JMA sequence");
    const data = parseBlock(root, bytes, from, to);
    if (!data.rows.some((row) => row.metric_key === "air_temperature_c" && row.value !== null))
      throw Error("Empty JMA block");
    for (const row of data.rows) rows.push(row);
    sources.push(data.provenance);
    next = offset(to, 1);
  }
  Object.assign(files, unzipSync(seed, { filter: ({ name }) => block.test(name) }));
  for (const key of Object.keys(files).sort()) {
    const match = block.exec(key);
    if (match) append(files[key], match[1], match[2]);
  }
  if (next <= through) {
    const from = next;
    try {
      const res = await request(jma, { method: "POST", body: form(from, through), signal: AbortSignal.timeout(25000) });
      if (!res.ok) throw Error("JMA download failed");
      const bytes = new Uint8Array(await res.arrayBuffer());
      append(bytes, from, through);
      files["weather/" + from + "_" + through + ".csv"] = bytes;
    } catch {
      console.warn("JMA unavailable, retaining previous observations");
    }
  }
  try {
    const res = await request(outlook, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw Error("Forecast download failed");
    const hours = weekly(await res.text(), today);
    if (!hours.some((h) => h.code !== null)) throw Error("No forecasts");
    files["weather/week.json"] = Buffer.from(JSON.stringify({ source: outlook, issued: today, hours }));
  } catch {
    console.warn("Open-Meteo unavailable, retaining previous forecast");
  }
  const end = offset(next, -1);
  return {
    files,
    sources,
    end,
    rows: rows.filter((r) => String(r.observed_date_jst) >= "2026-01-01" && String(r.observed_date_jst) <= end),
  };
}

export async function installWeather(
  db: DuckDBConnection,
  root: string,
  data: Awaited<ReturnType<typeof prepareWeather>>,
  base: string,
  sourceId = "jma-obsdl-toyama",
  station = "47607",
) {
  for (const row of data.rows) {
    row.source_id = sourceId;
    row.station_id = station;
  }
  for (const source of data.sources) source.source_id = sourceId;
  const path = join(root, "observations.ndjson");
  writeFileSync(path, data.rows.map((row) => JSON.stringify(row)).join("\n"));
  await createTable(db, TABLES.fact_weather_hourly);
  await db.run(
    "INSERT INTO fact_weather_hourly BY NAME SELECT * FROM read_ndjson_auto(" +
      sqlString(path) +
      ",auto_detect=true, sample_size=-1,convert_strings_to_integers=false, timestampformat='iso')",
  );
  await db.run(
    "INSERT INTO fact_weather_hourly BY NAME SELECT * FROM " +
      base +
      " WHERE NOT is_primary_source OR station_id <> " +
      sqlString(station) +
      " OR observed_date_jst NOT BETWEEN DATE '2026-01-01' AND DATE '" +
      data.end +
      "'",
  );
  const sources = { ...TABLES.dim_dataset_provenance, name: "weather_sources" };
  await createTable(db, sources);
  await upsert(db, sources, data.sources);
}
