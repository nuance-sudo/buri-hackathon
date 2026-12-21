# 分析 API と配信スナップショット

ローカルの Node.js サーバーと AWS の HTTP API → Lambda は、同じルーターと分析 Repository を使います。日時は JST（`Asia/Tokyo`）、座標は WGS84（`EPSG:4326`）です。 [Lakehouse データ契約](data-contract.md) · [ADR 0004](adr/0004-analytics-api-and-s3-snapshot.md)

## HTTP API

共通の GET は次の 12 経路です。ローカルと東京の実測版には [予測の取得](#予測の取得) が加わります。実測版とローカルの配信用 ZIP では [会話地図の初期表示](#会話地図の初期表示) も使えます。

| 経路 | クエリ | 成功時の JSON |
| --- | --- | --- |
| `GET /health` | 指定なし | `{ status: "ok", snapshotVersion, sourceMode, timezone, crs }` |
| `GET /locations` | `locationType` は `camera`、`tram_stop`、`event_venue` のいずれか。 `areaId` は空白だけを除く非空文字列 | `AnalyticsResult<Location>` |
| `GET /pedestrian-counts` | `locationId` は空白だけを除く非空文字列。 `dateFrom` と `dateTo` は実在する `YYYY-MM-DD` で両端を含む。 `hourJst` は先頭ゼロのない整数 0〜23。 `coreHoursOnly` は `true` または `false`。地図は単独の `month=YYYY-MM` を指定 | 通常は `AnalyticsResult<PedestrianCount>`、月指定は `AnalyticsResult<PedestrianMapDay>` |
| `GET /pedestrian-profiles` | `locationId`、`calendarDayType=weekday\|weekend_holiday`、`coreHoursOnly=true\|false` | `AnalyticsResult<PedestrianProfile>` |
| `GET /pedestrian-dates` | `locationId`、`dateFrom`、`dateTo` | `AnalyticsResult<PedestrianDateSummary>` |
| `GET /weather-hourly` | `dateFrom`、`dateTo`、`stationId`、`includeAuxiliary=true\|false` | `AnalyticsResult<WeatherHour>` |
| `GET /events` | `dateFrom`、`dateTo` | `AnalyticsResult<Event>` |
| `GET /location-context` | `locationId`、`radiusM=250\|500` | `AnalyticsResult<LocationContextItem>`。駐車場参照点を同梱した版では `parkingFacilities` も返す |
| `GET /mesh-profiles` | `statReferenceDate`、`minLon`、`maxLon`、`minLat`、`maxLat` | `AnalyticsResult<MeshProfileItem>` |
| `GET /transit-stop-hourly` | `date` は必須の実在する `YYYY-MM-DD`。 `stopId` は任意の非空文字列 | `AnalyticsResult<TransitHourResponse>` |
| `GET /location-tram-access` | `cameraLocationId` は非空文字列。 `maxDistanceMeters` は 0 以上の有限数。いずれも任意 | `AnalyticsResult<TramAccess>` |
| `GET /transit-network` | 指定なし | `AnalyticsResult<TramNetwork>` |

必須と記した項目以外は省略できます。 `dateFrom` と `dateTo` の両方がある場合は `dateFrom <= dateTo` が必要です。 `coreHoursOnly=true` は 05〜23 時の中核時間に絞ります。省略時は人流の実測で全時間帯、曜日別プロファイルで中核時間を返します。明示的な `false` は両経路とも全時間帯です。未知キーと同一キーの複数指定は 400 です。Lambda は API Gateway v2 の `rawQueryString` を使い、重複を検出します。 [API Gateway のペイロード仕様](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html)

`AnalyticsResult<T>` は `{ timezone, crs, dataClassification, provenance, notes, items }` です。地点は地点 ID 順、人流は地点 ID・JST 日付・時順です。該当なしは 200 と `items: []` を返します。観測値は `passingCount` に入り、未計測は `null`、計測されたゼロは `0` です。品質フラグ、データ区分、出典、注記も保持します。 `sourceMode` は `local-duckdb`、`local-delivery`、`s3` のいずれかです。 [レスポンス型](../src/contracts/models.ts)

- 日別一覧は人流 fact に行がある日を JST 日付順に返します。曜日・国民の祝日・日区分は `dim_datetime_jst` から取得し、日内で一つでも有効な時刻のある地点を `validLocationCount`、全観測枠が欠測の地点を `allMissingLocationCount` に数えます。 `totalPassingCount` は有効値の合計で、有効地点が 0 件なら `null` です。
- 曜日別プロファイルは元の Gold と同じ曜日・時刻粒度です。UI が平日、土日祝それぞれの合計を有効サンプル数で割り、曜日間の件数差を反映します。気象は既定で主ソースのみを返し、`includeAuxiliary=true` で補助ソースも対象にします。
- イベント一覧（`GET /events`）は `dim_event` と `dim_event_session` から対象期間のイベントと日別開催枠を返します。開催地座標は `venueLocationId` で `GET /locations?locationType=event_venue` と結び付けます。
- 地点別都市プロファイルは地点 ID・半径で結合します。 `mesh` と `urban` は各ソースの最新統計日、`populationSeries` は使える統計日を昇順で返します。片方だけ搭載する版では、他方の最新値は `null` です。 `parkingFacilities` は市営駐車場の施設参照点と R6 決算値です。
- メッシュは指定統計日、または収録済みの最新統計日を対象にします。範囲は中心座標に対する経度 −180〜180、緯度 −90〜90 の包含条件です。上下限の一方だけでも指定できます。大きなデータの既定表示は観測地点を囲む範囲に絞ります。秘匿・未掲載の値は `null` を保持します。 [MESH＋の出典と加工](data-mesh-plus.md) · [都市構造の出典と利用条件](data-urban-structure.md)
- 電停別の JST 時間帯の予定発車本数は `fact_transit_stop_hourly` から取得し、`feedVersion`、`feedStartDate`、`feedEndDate` を添えます。 `scheduledDepartures: 0` は運行予定なしを表します。有効な版がない日は `scheduledDepartures: null` と API の `validityStatus: "outside_feed_validity"` を返します。Lakehouse と Repository は既存の `out_of_feed_validity` を使います。
- 電車アクセスは `gold_location_tram_access` をカメラ地点 ID・距離順位順で返し、上限指定時は等号を含みます。距離は参照座標間の Haversine 直線距離で、徒歩目安は 80 m/分換算です。実際の道路経路・所要時間とは区別します。
- 路線ネットワークの電停 ID は `GET /locations?locationType=tram_stop` と対応します。共用軌道の区間と本数参照電停、系統形状と配色、代表電停を返します。路線形状を搭載していない版は 200 と `items: []`、未搭載注記を返します。

応答には `Content-Type: application/json; charset=utf-8`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff` を付けます。共通 12 経路の成功時は `X-Snapshot-Version` を返します。 `ALLOWED_ORIGIN` を設定すると、その値を `Access-Control-Allow-Origin` に使い、`X-Snapshot-Version` をブラウザーから参照可能にします。認証なしの UI は単純 GET を使います。共通ルーターで既知の経路に対する `OPTIONS` は 405 です。東京のチーム限定プレビューではブラウザーがアクセストークンを付け、API Gateway が CORS の事前リクエストに応答します。

| HTTP | `error.code` | 条件 |
| --- | --- | --- |
| 400 | `INVALID_QUERY_PARAMETER` | 未知・重複キー、型・範囲・日付順の違反 |
| 404 | `NOT_FOUND` | 未定義の経路 |
| 405 | `METHOD_NOT_ALLOWED` | 定義済みの経路に GET 以外。 `Allow: GET` を付与 |
| 503 | `SNAPSHOT_UNAVAILABLE` | ポインタ、マニフェスト、テーブルが未投入または欠損 |
| 500 | `SNAPSHOT_INTEGRITY_ERROR` | JSON、SHA-256、行数、契約の検証に失敗 |
| 500 | `INTERNAL_ERROR` | 予期しない処理失敗 |

エラーは `{ error: { code, message, details?: [{ field?, reason }] }, requestId? }` です。スタックトレースと内部のストレージ情報は応答に含めません。

### 予測の取得

`GET /forecast` はクエリを受け付けず、[ForecastResponse](../src/contracts/forecast.ts) の `{ days: [...] }` を返します。各日には対象日 `day`、基準モデル `primary`、各モデルの版と時刻 `models`、地点別の予測と実測 `sites` が入ります。各地点の `observations` が `null` なら実測未着、24 時間の配列内の `null` はその時台の欠測、`0` は観測されたゼロです。

- [ローカル](loop-harness.md#人流と路面電車の地図で予測を見る)では起動時の `--forecast-root` を読みます。未指定なら `{ days: [] }` を返し、この経路には版ヘッダーを付けません。
- [東京の実測版](aws-preview.md#実測版への切り替え)では非公開 S3 の固定 ZIP に収録した予測を返し、成功時は `X-Snapshot-Version` で版を示します。通常の全 14 経路で Cognito のアクセストークンと読み取りスコープが必要です。合成版の HTTP API は共通 12 経路だけを公開します。
- [12 月 6〜13 日の過去検証](aws-preview.md#12-月-613-日の過去検証)では `recalculated: true`、`publishedAs: "backtest"` を返します。`models[].issuedAt` は再計算時刻です。前日発行の実績と分けて集計します。

### 会話地図の初期表示

`GET /map-bootstrap` は引数を取らず、[MapBootstrap](../src/contracts/map-bootstrap.ts) を返します。1 回のリクエストで配信版を確定し、成功時の `X-Snapshot-Version` を後続の個別取得と照合します。

| フィールド | 対応する個別取得 |
| --- | --- |
| `locations`, `dates`, `network`, `forecast` | 全地点、実測日一覧、路線、予測。各 API のレスポンスを出典・注記を含む元の形式で格納 |
| `date` | 実測日一覧で `validLocationCount > 0` の最新日（JST） |
| `counts`, `weather`, `departures` | 上記 1 日分の人流明細、気象、市電の予定。時間帯別の属性・欠測と有効期間の表記は個別取得と共通 |

有効な実測日がなければ 503、クエリ付きは 400 です。配信用 ZIP を使わないローカルサーバーや合成版にはこの経路を設けません。独立した `--forecast-root` の予測を別の配信版と混ぜないためです。会場当日には公開版の `GET /event/map-bootstrap` にも[当日用の制限](adr/0009-public-access.md)を適用します。

### 地図の人流を月単位で読む

`GET /pedestrian-counts?month=2026-05` は JST の 5 月 1 日から 31 日までを対象に、地点・日付ごとに `locationId`、`observedDateJst`、`hours` を返します。`hours` の各要素は時刻順の `[hourJst, passingCount, qualityFlag, noticeText]` です。時刻は配列内の位置で推定せず、先頭の値を読みます。未計測の `null` と計測ゼロ、品質、注記は明細と同じです。出典・データ区分は応答全体に含みます。空月は 200 と空配列、不正な年月、重複、明細の検索条件との併用は 400 です。

月単位の取得はカレンダーのある通常地図で使います。[会話地図](conversation.md#地図から始める)は初回に最新の有効実測日の明細を読みます。日付を変えたり前週と比較したりするときは、不足分だけ日付指定で読み、起動時の配信版と照合します。

通常地図はカレンダー用の日別一覧から選択日を決めて、その月の人流を取得します。月を移動すると移動先を先読みし、日付を選ぶまで地図は変えません。日付の選択と比較基準日は同じ月の進行中の通信を共有します。取得済みの月は直近 3 か月分まで画面内のメモリに保持し、失敗した取得は再試行できます。気象・電停は日別、詳細表は地点と時刻別のままです。

日別一覧の `x-snapshot-version` を基準に、画面を表示中は 5 分ごととタブの再表示時に `/health` で版を確認します。変更時には一覧を読み直し、古い月のキャッシュを破棄して表示に必要な月を再取得します。認証状態の変更時にも破棄します。通常地図をチーム向けに配備した際は、予測、明細、曜日別集計、気象、電停の時刻表も版を照合しました。日次 ZIP の確認時刻は Lambda の実行環境ごとに最大 60 秒ずれるため、不一致の応答は表示せず、65 秒後に再取得します。「人流を再取得」で待たずに再試行できます。

配備する場合は先に API を更新し、ログイン済みの読み取り権限で月指定の 200 と版ヘッダー、通常の明細制限を確認してから画面を更新します。切り戻しは画面を先に戻します。API Gateway の経路、Cognito の設定、S3 の固定 ZIP と日次 ZIP の形式は変わりません。初回の ZIP 全体の取得と展開は従来通りで、DuckDB が指定月の必要な列を抽出します。

### 東京の実測版の取得範囲

人流の `/pedestrian-counts` の明細（`month` なし）は全地点で最長 7 日、1 地点で最長 180 日、気象の `/weather-hourly` は最長 90 日です。いずれも `dateFrom` と `dateTo` が必要です。人流で `locationId` と `hourJst` を両方指定した場合は期間の制限を外します。 [実測版 Lambda](../src/api/toyama-lambda.ts)

## S3 の公開形式

以下は共通の版付き JSON 配信の形式です。東京の実測版は CDK に指定した SHA-256 で `snapshots/<version>/preview.zip` を固定し、日次台帳や `current.json` の更新とは独立して切り替えます。

```text
snapshots/
  current.json
  v1/
    delivery-manifest.json
    tram-network.json （任意）
    tables/
      dim_location.json
      dim_dataset_provenance.json
      fact_pedestrian_hourly.json
      … 残り 9 テーブル
```

`current.json` は `{ version, manifestKey, publishedAtJst }` です。マニフェストは `format: "toyama-pulse-delivery-json"`、`schemaVersion`、`snapshotVersion`、`timezone`、`crs`、`dataClassification`、`notes`、`generation` と、テーブル名ごとの `tables[name]: { key, rowCount, sha256 }` を保持します。 `generation` は Parquet マニフェストの生成情報で、対象日や GTFS 版の解決に使います。テーブルは列順を固定した snake_case の行の JSON 配列です。SHA-256 は末尾の LF を含む UTF-8 ファイル全体を対象にします。

`tables` は Lakehouse v1.0.0 の 12 テーブルを引き続き保持します。独立した任意フィールド `extensionTables` には `gold_mesh_profile`、`gold_location_mesh_features`、`gold_location_urban_structure` のうち搭載分を宣言します。各宣言の `key` は同じ `tables/` 内を指し、SHA-256・行数・列型・自然主キーを拡張契約で検証します。駐車場の `parkingReference` も任意で、同じ版の `parking-reference.json` の SHA-256 と件数を保持します。拡張宣言のない旧スナップショットでは、都市プロファイルとメッシュの経路は 200、`items: []`、未搭載注記を返します。

路線形状を同梱する版は、任意フィールド `tramNetwork: { key, rowCount, sha256 }` で `snapshots/<version>/tram-network.json` を宣言します。JSON は単一の `TramNetwork` オブジェクトで `rowCount` は常に 1 です。読み込み時に SHA-256、ID の一意性、経緯度の範囲、表示属性、データ区分を検証します。合成スナップショットは `synthetic_fixture` の路線形状を使用します。 [ネットワーク型と検証](../src/contracts/tram-network.ts)

公開時は新しい版のオブジェクトをすべて配置してから、最後にポインタを差し替えます。公開済みの版は固定し、ロールバック時は保持している旧版にポインタを戻します。Lambda はリクエストごとにポインタを読み、同じ版の検証済み Repository を再利用します。新しい版は全テーブルの検証が済んでからキャッシュに入ります。

## ローカルで実行

```sh
make setup
npm run build
npm --prefix apps/web run build
npm run fixture:build -- --output .artifacts/api/parquet
npm run api:local -- --source .artifacts/api/parquet --web apps/web/dist \
  --extensions data/fixtures/synthetic/lakehouse-extensions
```

ブラウザーで `http://127.0.0.1:4174/` を開きます。API はループバックにバインドし、`--port 0` で空きポートを選べます。 `--web` を省略すると API のみを配信します。UI の既定は同一オリジンです。API を別オリジンに置く場合は、UI のビルド時に `VITE_API_ORIGIN` を、CDK の synth 時に `-c allowedOrigin=<UI のオリジン>` を設定します。

ローカル配信用 JSON に切り替える場合は、上のサーバーを停止して次を実行します。Fabric 出力を読む場合はエクスポーターに `--format fabric` を指定できます。既定の `auto` はソースの Parquet マニフェストで形式を判別します。

```sh
npm run snapshot:export -- --source .artifacts/api/parquet --output .artifacts/api/delivery \
  --version v1 --published-at-jst 2026-05-06T09:00:00+09:00 \
  --extensions data/fixtures/synthetic/lakehouse-extensions
npm run api:local -- --source .artifacts/api/delivery --format delivery --web apps/web/dist
```

`snapshot:export` と Parquet モードの `api:local` は、拡張 JSON を一つのディレクトリで指定する `--extensions` と、`--mesh-gold`、`--urban-gold`、`--parking-reference`、`--tram-network` による個別指定に対応します。指定ディレクトリに `tram-network.json` があれば読み込み、`--tram-network <JSON ファイル>` を指定した場合はそちらを優先します。 `api:local --format fabric` は Fabric の Parquet を直接参照します。 `--format delivery` は版付きマニフェストの拡張宣言を読みます。 [富山 27 地点のローカルプレビュー](loop-harness.md#富山-27-地点をローカルで確認する)

## Stage 2 と CDK

```sh
make setup-emulator
make verify-emulator
make logs-emulator
```

Stage 2 は本体の `ToyamaPulseApiStack` を Emulator 内に配備し、未投入 503、v1 の正常系・異常系、v2 の地点名・メッシュ値・版ヘッダーを確認します。v1・v2 ともに TRAM 3 経路、有効期間外の `null`、距離上限、400・405 を検証します。標準 AWS 向けの synth では、ルートで `npm run build` と `npm run build:lambda` を実行してから、`infra/cdk` の `npm run build` と `npm run synth` を実行します。標準配備は `cdk deploy` のアセット方式を使います。Node.js 24 に更新し、[東京のチーム限定プレビュー](aws-preview.md)で合成版から実測版に切り替えました。実測版では認証必須の `GET /forecast` を追加し、人流・気象の取得期間を制限します。[対象期間と切り替え](aws-preview.md#実測版への切り替え) を参照してください。[合成 12 経路の比較](web-functions.md)を終え、実測版では API Gateway と通常の Lambda を継続しています。 [Amplify の配備と認証](aws-preview.md) · [Stage 2 検証](loop-harness.md#stage-2-を手元で再現する) · [実環境統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14)
