# Lakehouse データ契約 v1.0.0

[AWS 移行計画](adr/0008-aws-hackathon.md) の Bronze・Silver・Gold と、DuckDB が読む Parquet スナップショットに共通する契約です。TypeScript のレジストリに列順・型・NULL 可否・自然主キー・データ区分を定義します。`jsonSchema(tableName)` が行単位の JSON Schema Draft 2020-12、`sparkSchema(tableName)` が Spark StructType JSON を返します。 [スキーマ定義](../src/contracts/schemas.ts) · [設計決定](adr/0003-data-contract-and-local-adapter.md)

## Bronze

| 対象 | 保持する情報 |
| --- | --- |
| 人流 | 日次静的 CSV の原本バイトと HTTP ステータス。CP932・CRLF、行見出し、末尾注記を保持。補助の `/db/` UTF-8 BOM 出力は独立して保管し、24 時間の欠測補完には使わない |
| GTFS | 版別 ZIP と配布履歴・対象日、取得済み `feed_info`・`calendar_dates` など。版ごとの元ファイルを保持 |
| 気象 | 主ソースは obsdl の公式時別 CSV。原本、取得オプション、現象なし情報・品質情報・均質番号を保持。AI カメラサイトのヘッダーなし 4 列 CSV は別ソース |
| イベント | 公表 URL と取得記録、会場・日別セッションの構造化入力。許可を確認した範囲で原本を保管 |
| 取得台帳 `bronze_receipt` | 自然キー `(source_id, dataset_version, object_path)`。原本 URL、取得日時、HTTP ステータス、SHA-256、文字コード、取得オプション、データ区分。404 では原本ハッシュを `null` にする |

## Silver

表の「出典」は `source_id`、`dataset_version`、`fetched_at_jst`、`data_classification` を指します。イベントでは取得日時を `source_fetched_at_jst` として保持します。

| テーブル | 自然主キー | 主な列・制約 |
| --- | --- | --- |
| `dim_location` | `location_id` | 地点種別、表示名、エリア、CRS、経度・緯度、座標精度・根拠、出典。カメラ台数・CSV 系統・属性対応・方向内訳は非カメラ地点で `null` |
| `dim_datetime_jst` | `observed_at_jst` | JST 日付・時、ISO 曜日、和名、週末・国民の祝日、`weekday` / `weekend_holiday`、中核時間。祝日は版付き暦入力を使用 |
| `dim_dataset_provenance` | `source_id, dataset_version` | ドメイン、出典名・URL、ライセンス、表示用帰属、取得日時、原本ハッシュ、データ区分、注記。複数原本の fixture は並べ替えた取得対象パスと SHA-256 一覧からハッシュを作る |
| `fact_pedestrian_hourly` | `location_id, observed_date_jst, hour_jst` | JST 時間枠、通行人数、性別 2、年代 8、滞留 5、方位 4、EV・階段 4、注記、中核時間、品質、出典。観測不能な指標は `null` |
| `fact_transit_stop_hourly` | `stop_id, service_date_jst, hour_jst` | JST 時間枠、予定便数、サービス ID・路線 ID の配列、選定フィードの UID・版・期間、有効性、出典。電停の地点 ID が空間マートと対応 |
| `fact_weather_hourly` | `source_id, station_id, observed_date_jst, hour_jst, metric_key` | JST 時間枠、値、原値、単位、時刻の意味、品質、現象なし、均質番号、主ソース判定、出典 |
| `dim_event` | `event_id` | イベント名、時刻精度、会場の地点 ID、近傍カメラ ID 配列、公表 URL、出典、注記 |
| `dim_event_session` | `event_id, session_date_jst` | 日別開始・終了時刻、時刻精度、基準日候補、比較カメラ、比較時間枠。出典・区分はイベントから継承 |

## Gold

| テーブル | 自然主キー | 集計・結合 |
| --- | --- | --- |
| `gold_pedestrian_hourly_with_weather` | `location_id, observed_date_jst, hour_jst` | 人流・品質・出典、地点の表示名・エリア・座標・精度、曜日・祝日・中核時間、指定した主観測所の気温・降水・日照と降水現象なし。主ソース行が欠けた枠も残す |
| `gold_pedestrian_by_hour_dow` | `location_id, calendar_day_type, day_of_week_iso, hour_jst` | 平均・合計、有効・欠測・ゼロ件数。ゼロを含む有効値で平均を計算し、全欠測は平均・合計とも `null` |
| `gold_location_tram_access` | `camera_location_id, stop_location_id` | カメラと電停の Haversine 直線距離、80 m/分で換算した徒歩目安、距離順（同距離は電停 ID 順）。予定便数は対象日と `stop_id` で結合 |
| `gold_ripple_event_comparison` | `event_id, event_date_jst, baseline_date_jst, location_id, hour_jst` | 同地点・同曜日、指定枠に完全に収まる時間帯の開催／基準カウント、差分と率、両日の降水と比較判定、有効枠、因果への注記 |

## 型と不変条件

| 論理型 | TypeScript | DuckDB | Parquet | Fabric Spark / Delta |
| --- | --- | --- | --- | --- |
| 文字列・日内時刻 `HH:mm:ss` | `string` | `VARCHAR` | `BYTE_ARRAY / UTF8` | `string` |
| 時・曜日・順位等 | `number` | `INTEGER` | `INT32` | `integer` |
| カウント・サンプル数 | `number`（安全な整数） | `BIGINT` | `INT64` | `long` |
| 測定値、平均、率、距離 | `number` | `DOUBLE` | `DOUBLE` | `double` |
| 真偽値 | `boolean` | `BOOLEAN` | `BOOLEAN` | `boolean` |
| JST 日付 | `string`（`YYYY-MM-DD`） | `DATE` | `INT32 / DATE` | `date` |
| 時点 | `string`（`+09:00`） | `TIMESTAMP WITH TIME ZONE` | `INT64 / TIMESTAMP_MICROS`（UTC 調整済み） | `timestamp` |
| ID 配列 | `string[]` | `VARCHAR[]` | `LIST<BYTE_ARRAY / UTF8>` | `array<string>` |

- Fabric のセッション・DuckDB のセッション・API は `Asia/Tokyo` を基準にします。Parquet の UTC 時点を API で `+09:00` 付き ISO 8601 に変換し、JST 日付と時間枠の開始時の一致を検査します。時間枠は開始を含み終了を含まない 1 時間です。
- 地点は WGS84（`EPSG:4326`）、順序は経度・緯度です。27 カメラの参照座標は出典と精度付きの別マスタで管理します。 [参照マスタの照合・精度](../data/reference/README.md)
- `null` は未知・未計測・対象外です。数値 `0` は取得値または対象期間内の 0 件です。ID 配列の空配列は既知の該当なしを表します。NaN と無限大は認めません。必要列は Parquet の実データと Delta の論理メタデータの双方で検査します。DuckDB は必須列も物理上 `OPTIONAL` と書き出すため、その場合も論理制約と実際の NULL 保持を検査します。
- 出典は安定 ID・データ版・取得日時・データ区分・利用条件・ハッシュで追跡します。区分は `observed`、`scheduled`、`estimated`、`administrative_plan`、`virtual_scenario`、`synthetic_fixture`、`unverified`。人流と気象庁は観測、GTFS と公表イベント時刻は予定、参照座標は推計、出所未確認の補助気象は未検証です。匿名合成出力は全ドメインで `synthetic_fixture` です。

## ドメイン変換

- **人流**。CP932 をデコードし、指標カテゴリと NFKC 正規化したデータ名で列を解決します。過去の短いスキーマの指標欠落、駅構内の性別・年代非対応、404 は欠測を保持します。注記付き全ゼロは未計測として扱い、属性のみの欠測注記がある日に通行カウントが入っていれば保持します。注記なし全ゼロは 0 を保ち、品質フラグを付けます。24 時間を保持し、中核は 05〜23 時です。4 方向、地下道の南北＋EV・階段 6 区分は排他内訳です。カテゴリ重複のない再取得は自然キーで冪等に取り込み、同じ入力版内の値の衝突はエラーにします。通行量は延べ通過カウントとして表示し、ユニーク人数や個人の経路は推定しません。 [人流調査](ai-camera-pedestrian-data.md)
- **GTFS**。市内電車の対象フィードを選び、`route_type=3` を受け入れます。事業者名を trim し、対象日を含む版のうち開始日が最新の版（同日は UID 順）を使用します。`calendar_dates` の追加・除外を適用し、乗車不可を指定した発車を予定便数の対象から外します。24 時台の発車は同じ版で前日も有効な場合に翌日の時間枠へ入れます。今回の実フィード調査では 24 時超えは確認されていません。版の有効期間外は `null`、期間内の便なしは `0` です。有効期間内でスナップショットに収録していない日はエラーにします。予定便数と実乗客数・実運行実績を区別します。 [GTFS 調査](gtfs-map-buildings.md)
- **気象**。気温・積雪は正時値を同じ時間枠に、前 1 時間積算の降水・日照・降雪は枠終了時刻の値を枠開始時刻に結合します。翌日 00 時の積算は前日 23 時枠です。obsdl の数値 `0.0` と現象なし情報 `1` を区別し、現象なしフラグは `0` が `false`、`1` が `true`、空欄が `null` です。品質 `8` は正常（現象なしの場合は `no_phenomenon`）、`5` は準正常、`4` は資料不足で値を保持し Gold 結合から除外します。 `2`（疑問値）・`1`（欠測）・`0`（観測・統計項目外）は値を `null` とし、原値と均質番号を保持します。Silver には `snowfall_cm`（cm、積算、現象なし情報あり）を追加しました。補助配信は `includeAuxiliary: true` のときに別ソースとして返し、補助の積雪で主ソースの欠測を補いません。 [ADR 0005](adr/0005-weather-obsdl-unification.md) · [気象調査](events-weather-data.md)
- **イベント**。`exact_datetime` は開始と終了あり、`multi_day_per_day_hours` は日別の開始と終了あり、`start_time_only` は終了が `null`、`date_only` は開始・終了とも `null` です。Silver は日別、API は `sessions[]` で返します。日付フィルターは該当するセッションを返します。RIPPLE は両日の観測値があれば差を計算し、基準値が 0 なら率は `null` です。降水一致は利用可能な主ソース値と現象なしフラグによる比較です。どちらかの降水が欠測なら比較判定は `null` です。観測差分の表示に因果効果を含めません。 [イベント調査](events-weather-data.md)

## ローカルで実行

リポジトリルートで Node.js 20.19.6 または 24 を使います。

```sh
npm ci
npm run typecheck
npm run build
npm run contract:export -- --output .artifacts/contract/schema
npm run fixture:build -- \
  --output .artifacts/contract/local --fabric .artifacts/contract/fabric
npm run parity -- \
  --local .artifacts/contract/local --fabric .artifacts/contract/fabric \
  --report .artifacts/contract/parity.json
```

契約 CLI は Bronze・Silver・Gold の計 13 件について `<table>.schema.json` と `<table>.spark.json` を出力し、`type-mappings.json` も保存します。#8 の PySpark Notebook は Spark 定義を `StructType.fromJson()` に渡して Delta テーブルを作ります。ビルド済み CLI は `dist/` の ESM を Node.js で実行します。

ビルダーは一時ディレクトリでスナップショットを完成させてから公開します。同じ出力先への再実行ではマニフェストと既存ファイルのハッシュを照合し、内容が異なる版は別ディレクトリへ生成します。生成した Parquet は Git に登録しません。DuckDB は拡張の自動インストール・読み込みを無効にし、指定したローカルディレクトリ内のファイルにアクセスします。

`DuckDBParquetAdapter` と `FabricLakehouseSnapshotAdapter` は非同期の `AnalyticsRepository` を実装します。`listLocations()` と `getPedestrianCounts()` は `timezone`、`crs`、`dataClassification`、`provenance`、`notes`、`items` を camelCase のオブジェクトで返します。HTTP 層は `serializeAnalyticsResult()` またはフレームワークの JSON 出力を使えます。読み取り完了時は Adapter の `close()` で DuckDB の接続を解放します。 [Adapter ポート](../src/adapters/ports.ts) · [レスポンス型](../src/contracts/models.ts)

Fabric スナップショットは `tables/<table_name>/part-*.parquet` と `_fabric_export_manifest.json` を配置します。各テーブルのマニフェストに列・自然キー・行数・ファイル SHA-256・`delta.version`・`delta.schemaString` を保存します。Fabric 側では `spark.sql.session.timeZone=Asia/Tokyo` と `spark.sql.parquet.outputTimestampType=TIMESTAMP_MICROS` を指定し、出力する Delta 版の全行を Parquet に書き出します。圧縮・パート境界は比較対象外です。検証は各パートの物理形式、マニフェスト、論理制約、データ値と API 応答を比較し、比較結果を詳細 JSON で出力し、全項目が一致すれば終了コード 0、差分があれば 1 を返します。Stage 1 では従来の形式・差分検知に加え、#8 の独立 Python パイプラインを 2 回実行し、Parquet のパリティと GeoJSON 3 層を確認します。この照合は旧形式の互換性を検証します。AWS への移行では [#45](https://github.com/nuance-sudo/buri-hackathon/issues/45) で Athena との型対応・日時変換・値を別途照合します。 [旧 Fabric 実行手順](fabric-pipeline.md) · [独立パイプラインのテスト](../tests/fabric-pipeline.test.ts) · [Fabric パリティテスト](../tests/fabric-parity.test.ts)
