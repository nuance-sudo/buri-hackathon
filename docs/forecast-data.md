# 人流予測に使えるデータと残作業

2026 年分は 2026-12-11 に調べたローカル版 `.artifacts/real-2026-full/` の記録。原本・台帳・Parquet は Git に含まれない。**12 月 13 日夜からは東京の AWS で日次運用中。** 現在の発行・照合は[予測の運用](forecast-flow.md)、モデル選定は[過去検証の結果](forecast-study.html#base)を参照する。

## 27 地点の人流

対象は 2026-01-01〜12-05 の 339 日間（JST）。2026-12-06 に一括取得した。地点ごとの延べ通過数を扱う。[AI カメラの調査](ai-camera-pedestrian-data.md) に取得方法・観測時間帯・利用条件を記録している。

| 確認したもの | 結果 |
| --- | --- |
| 取得台帳 | 27 地点 × 339 日で 9,153 件。HTTP 200 の CSV 9,018 件は全件で取得記録の SHA-256 と一致 |
| 取得時の HTTP 404 | 1/28、3/11、10/25、11/2、11/13 の全地点で計 135 件。後日公開・訂正の有無は未確認 |
| 00〜23 時の枠 | 219,672 行。通過数あり 216,432 行（うちゼロ 35,994 行）、欠測 3,240 行 |
| 05〜23 時の枠 | 173,907 行。品質フラグが `ok` の行は 170,373 件（うちゼロ 2,113 件）、終日ゼロで注記なし 969 件、欠測 2,565 件 |

24 時間分の行があっても、全時間帯の観測を保証できない。翌日 24 時間を予測対象とし、主な比較には 05〜23 時の `is_core_observation_hour` と品質フラグを使う。欠測をゼロで埋めず、`all_zero_unannotated` の扱いと深夜帯の集計を分ける。モデル間で比較できた件数と除外理由を報告する。

## 2023〜2025 年の人流

2026-12-13 に 2023-02-25〜2025-12-31 の 1,041 日 × 27 地点を収集した。2026-12-15 に台帳と原本の SHA-256 を照合し、時別の事実表 673,392 行を生成した。2023 年の 49 地点日は旧形式で通行人数が欠測している。これらは過去の分析に使う。後日取得した実測は当時の前日発行の実績に含めない。[過年度の取得結果と再現](passages-update.md#過年度の取得結果と再現)

## 初回の検証計画（12 月 11 日時点）

[初回の過去検証結果と再現手順](forecast-backtest.md) に、基準モデルと Chronos-3 Mini の比較を記録した。

1. **過去検証を始める**　[#27](https://github.com/nuance-sudo/buri-hackathon/issues/27) で評価期間と欠測の扱いを先に固定する。前週値・過去 4 週の同曜日同時刻平均を基準に、過去の人流を使うモデルと Chronos-3 Mini をローカル CPU で比較する。各回の予測時点より前の履歴だけを入力する。一括取得した履歴からは当時の公開時刻や訂正前の値を確定できないため、公開遅延の仮定を明記する。
2. **日々の入力を整える**　[#29](https://github.com/nuance-sudo/buri-hackathon/issues/29) で 12/6 以降の人流と未取得分を確認し、取得時刻・遅延・訂正を版ごとに残す。2023-02-25〜2025 年の取得可能な履歴は別途拡張する。[#26](https://github.com/nuance-sudo/buri-hackathon/issues/26) では予測発行時点に取得済みの人流と曜日から始める。 [日次取得と版付き Parquet の生成手順](passages-update.md) を参照してください。
3. **基準モデルで発行する**　[#28](https://github.com/nuance-sudo/buri-hackathon/issues/28) で前日中に発行時刻・対象時刻・地点・入力版・モデル版・予測値を固定し、実測公開後に照合する。過去検証や後日補った日を事前予測の実績に含めない。Chronos-3 Mini の採否、過年度の追加、AWS 配備は並行して進める。

## 追加データの扱い（12 月 11 日時点）

| データ | 手元にあるもの | 予測で使う前に確認すること |
| --- | --- | --- |
| [気象 #30](https://github.com/nuance-sudo/buri-hackathon/issues/30) | 気象実測表に 1/1〜12/6 の 340 日分の行。別途 `input/weather_obsdl/` に公式 CSV | [ADR 0005](adr/0005-weather-obsdl-unification.md) に沿って出典・品質・ハッシュを確認した obsdl から再生成する。天気予報は発行・取得・対象時刻を持つ版を別に保存し、対象日の実測で代用しない |
| [交通・行事 #31](https://github.com/nuance-sudo/buri-hackathon/issues/31) | GTFS 2 版、39 電停、339 日分の予定。イベント表 2 件、2026 年の祝日カレンダー | ダイヤの有効期間、イベントの公表・変更・取得時刻、年末年始の予定を確認する。地図プロトタイプのイベント 19 件とは収録範囲が異なる |

## 手元の版を照合する

リポジトリ直下から確認する。取得一覧は `.artifacts/real-2026-full/python/bronze/bronze_batch.json` の `pedestrian`。同じディレクトリの `originals/passages/toyama-2026-full-v1/` 配下の各 CSV と、`receipts/passages/toyama-2026-full-v1/` 配下の対応する `.csv.json` の `content_sha256` を突き合わせる。

次の SQL は DuckDB でローカルの旧形式の出力を確認する。[地図プレビュー](loop-harness.md#富山-27-地点をローカルで確認する) のプロトタイプから再生成した表は 05〜23 時だけを収録しているため、集計元を記録する。

```sql
SELECT is_core_observation_hour, quality_flag,
       count(*) AS slots,
       count(DISTINCT (location_id, observed_date_jst, hour_jst)) AS unique_slots,
       count(passing_count) AS non_null,
       count(*) FILTER (WHERE passing_count = 0) AS zeros
FROM read_parquet('.artifacts/real-2026-full/fabric-v2/tables/fact_pedestrian_hourly/*.parquet')
GROUP BY is_core_observation_hour, quality_flag
ORDER BY is_core_observation_hour DESC, quality_flag;
```

[開発ロードマップ](roadmap.html) · [設計方針](adr/0008-aws-hackathon.md) · [引き継ぎ](../HANDOFF.md)
