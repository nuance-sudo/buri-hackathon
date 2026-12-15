// One-time offline migration of the December 14 fixed preview. No AWS credentials required.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { unzipSync, zipSync } from "fflate";
import { connect, copyParquet, FABRIC_MANIFEST, readJson, select, sha256, sqlString } from "../adapters/storage.js";
import type { SnapshotManifest } from "../adapters/ports.js";
import { buildDailyArchive } from "./daily-archive.js";
import { digest, parquetFiles } from "./toyama-archive.js";

const [basePath, snapshotPath, calendarPath, ledgerPath, out] = process.argv.slice(2);
if (!out) throw new Error("Expected base.zip, history manifest.json, syukujitsu.csv, ledger.zip and output.zip");
const base = readFileSync(basePath);
if (digest(base) !== "b84c2dafb0d023ab25a31b4ea6372c593edec4ceec578df3e311ccf5f2c4c787") {
  throw new Error("Expected the original Dec 14 team preview");
}
const ledger = readFileSync(ledgerPath);
if (digest(ledger) !== "c163ad96b0aec3c010d597fcd027a4eb029799c8a3c5ff86c1646bbfdd235fb3") {
  throw new Error("Expected the ledger used to verify the Dec 14 observations");
}
const history = readJson<{ id: string; tables: SnapshotManifest["tables"] }>(snapshotPath);
const directory = dirname(resolve(snapshotPath));
const fact = "fact_pedestrian_hourly";
const clock = "dim_datetime_jst";
const sources = "dim_dataset_provenance";
const tram = "fact_transit_stop_hourly";
const path = join(directory, fact + ".parquet");
const hash = sha256(path);
if (history.id !== "24edf9e578ee2d7ac6cd63480e5248c30d98d8ae7f00441ef1785058b1101d45" ||
    hash !== history.tables[fact].files[fact + ".parquet"] ||
    hash !== "46882a361dd873c89d9864bcc5fea427a57f47e033acf5a23c0fa97a11a881d3") {
  throw new Error("Unexpected history snapshot");
}
// The Cabinet Office CSV also includes substitute holidays. Check just the relevant dates.
const days = readFileSync(calendarPath, "latin1").split(/\r?\n/).filter(s => /^202[345]\//.test(s)).map(s => s.split(",")[0]);
const holidayHash = digest(Buffer.from(days.join("\n") + "\n"));
if (holidayHash !== "2122ccfec4a5aaee070bb07368e6b53923f3a8c93522794cd7d506bbf379eace") {
  throw new Error("Check historical holiday dates");
}
const files = unzipSync(base);
const manifest: SnapshotManifest = JSON.parse(Buffer.from(files[FABRIC_MANIFEST]).toString());
const root = mkdtempSync(join(tmpdir(), "toyama-history-"));
try {
  for (const [name, expected] of parquetFiles(manifest)) {
    if (digest(files[name]) !== expected) throw new Error("Invalid base table");
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), files[name], { flag: "wx" });
  }
  const { db, close } = await connect([root, directory]);
  try {
    const source = (table: string) => "read_parquet([" + Object.keys(manifest.tables[table].files)
      .map(name => sqlString(join(root, name))).join(",") + "])";
    const append = async (table: string, query: string, count: number) => {
      const name = "tables/" + table + "/part-history.parquet";
      const target = join(root, name);
      const declaration = manifest.tables[table];
      await copyParquet(db, query + " ORDER BY " + declaration.primary_key.join(", "), target);
      const [{ n }] = await select(db, "SELECT count(*) n FROM read_parquet(" + sqlString(target) + ")");
      if (n !== count) throw new Error("Unexpected row count for " + table);
      files[name] = readFileSync(target);
      declaration.files[name] = digest(files[name]);
      declaration.row_count += count;
      delete declaration.delta;
    };
    // Keep per-CSV provenance in the analytics snapshot. The map serves one source
    // per historical release, so its calendar doesn't ship 28,058 source URLs.
    const version = sqlString("history-" + history.id);
    await append(fact, `SELECT * REPLACE (CASE WHEN quality_flag = 'ok' THEN passing_count END AS passing_count,
      ${version} AS dataset_version) FROM read_parquet(${sqlString(path)})`, 673392);
    await append(sources, `SELECT 'passages' source_id, ${version} dataset_version, 'pedestrian' AS domain,
      '富山市 AI カメラ人流データ（2023〜2025年）' source_name,
      'https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html' source_url,
      '富山市のデータを利用している旨を表示' license_note, '富山市 AI カメラ人流データ' attribution_text,
      'observed' data_classification, max(fetched_at_jst) fetched_at_jst, '${hash}' content_sha256,
      '過年度の時別 Parquet の SHA-256。取得日時は原本の最終取得。' notes FROM read_parquet(${sqlString(path)})
      UNION ALL SELECT 'clock', ${version}, 'calendar', '内閣府 国民の祝日（2023〜2025年）',
      'https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv', '内閣府のウェブサイト利用条件を参照',
      '内閣府 国民の祝日', 'administrative_plan', TIMESTAMPTZ '2026-12-15 20:50:08.744441+09',
      '${holidayHash}', '対象年の祝日の日付列を改行で連結した SHA-256。'`, 2);
    await db.run(`CREATE VIEW historical_clock AS WITH hours AS (
      SELECT t::TIMESTAMPTZ observed_at_jst, t::DATE date_jst, hour(t)::INTEGER hour_jst,
        isodow(t)::INTEGER day_of_week_iso, substr('月火水木金土日', isodow(t), 1) day_of_week_ja,
        isodow(t) >= 6 is_weekend, t::DATE IN (${days.map(day => "DATE " + sqlString(day.replaceAll("/", "-"))).join(",")}) is_national_holiday
      FROM generate_series(TIMESTAMP '2023-02-25', TIMESTAMP '2025-12-31 23:00', INTERVAL '1 hour') h(t))
      SELECT *, IF(is_weekend OR is_national_holiday, 'weekend_holiday', 'weekday') AS calendar_day_type,
        hour_jst >= 5 AS is_core_observation_hour FROM hours`);
    await append(clock, "SELECT * FROM historical_clock", 1041 * 24);
    // Feed e1621ea0 starts on September 1. Its five 2025 exceptions switch to weekend service.
    const services = await select(db, `SELECT date_jst FROM historical_clock WHERE date_jst >= DATE '2025-09-01'
      AND hour_jst = 0 ORDER BY date_jst`);
    await append(tram, `SELECT s.* REPLACE (d.date_jst AS service_date_jst, d.observed_at_jst AS observed_at_jst)
      FROM ${source(tram)} s JOIN historical_clock d USING (hour_jst)
      WHERE d.date_jst BETWEEN s.feed_start_date AND s.feed_end_date
      AND s.service_date_jst = IF(d.calendar_day_type='weekday', DATE '2026-01-05', DATE '2026-01-04')`, 122 * 39 * 24);
    manifest.generation.transit_target_dates.unshift(...services.map(row => String(row.date_jst)));
    // Match listPedestrianDates: only camera-days with fact rows enter the denominator.
    const summary = await select(db, `WITH totals AS (
      SELECT observed_date_jst, location_id, sum(passing_count) n FROM ${source(fact)}
      WHERE observed_date_jst < DATE '2026-01-01' GROUP BY ALL)
      SELECT date_jst AS "observedDateJst", day_of_week_iso AS "dayOfWeekIso", day_of_week_ja AS "dayOfWeekJa",
        is_weekend AS "isWeekend", is_national_holiday AS "isNationalHoliday", calendar_day_type AS "calendarDayType",
        count(n) AS "validLocationCount", count(location_id)-count(n) AS "allMissingLocationCount", sum(n) AS "totalPassingCount",
        'observed' AS "dataClassification"
      FROM historical_clock LEFT JOIN totals ON date_jst=observed_date_jst WHERE hour_jst=0 GROUP BY ALL ORDER BY date_jst`);
    const dates = JSON.parse(Buffer.from(files["dates.json"]).toString());
    dates.items.unshift(...summary);
    files["dates.json"] = Buffer.from(JSON.stringify(dates));
    files[FABRIC_MANIFEST] = Buffer.from(JSON.stringify(manifest));
  } finally {
    close();
  }
  // Rebuild profiles and run the same primary key, timetable and forecast checks as the morning refresh.
  const seed = zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) });
  const result = await buildDailyArchive(seed, digest(seed), ledger, new Date("2026-12-15T20:00:00+09:00"));
  writeFileSync(out, result.bytes, { flag: "wx" });
  console.log(result.hash);
} finally {
  rmSync(root, { recursive: true, force: true });
}
