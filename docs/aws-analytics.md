# 都市データの集計と配信版の検証

[#45](https://github.com/nuance-sudo/buri-hackathon/issues/45) は合成入力で、原本から配信用 JSON の公開までを検証します。実データの入力・東京での実行は [#96 の手順](aws-analytics-real-data.md)を使います。既存の日次取得台帳を再利用し、集計結果を版別に保存します。[設計方針](adr/0008-aws-hackathon.md) · [データ契約](data-contract.md) · [配信契約](api-contract.md)

## 合成データで再現する

リポジトリのルートで実行します。個別ビルドのバケット名は SQL と Glue 定義に埋め込む文字列です。ビルドは AWS に接続しません。

```sh
make setup
make verify
npm run analytics:build -- --output .artifacts/analytics/v1 --version v1 \
  --bucket toyama-analytics --published-at-jst 2026-06-02T09:00:00+09:00
```

同じコマンドを繰り返すと既存出力と全ファイルの SHA-256 を照合します。異なる版や破損した出力があれば失敗し、既存のディレクトリを残します。新しい版は出力先と版名を両方変えます。版名は英小文字、数字、アンダースコアの 1〜48 文字で、先頭は英数字です。

| 出力先 | 用途 |
| --- | --- |
| `plan.json` | 版専用のデータベース名、Glue の外部表 8 件、Athena の CREATE TABLE AS SELECT（CTAS）4 件と実行順、クエリ結果の保存先 |
| `objects/bronze/originals/`、`objects/bronze/batches/<版>/` | 原本をハッシュで共有し、取得台帳を版別に保存。404 のハッシュは null。出典と利用条件は Silver の出典表に対応 |
| `objects/silver/<版>/<表>/` | TypeScript で正規化した Parquet。気象の主系列には [obsdl](adr/0005-weather-obsdl-unification.md) を使う |
| `objects/gold-reference/<版>/<表>/` | 同じ SELECT を DuckDB で実行した比較用 Parquet。Athena の出力先 `gold/<版>/<表>/` は空けておく |
| `objects/runs/<版>/` | 再処理した JST 日付範囲、行数、主キー、型、ハッシュ、GeoJSON 3 層。品質フラグは各表の行に保持 |
| `objects/snapshots/<版>/` | 配信用の 12 表とマニフェスト。照合後に `snapshots/current.json` を最後に切り替える |

Stage 1 は既存の DuckDB 集計と 12 表を全件比較し、旧 Python パイプラインの取得台帳と GeoJSON を照合します。自然キーの重複や必須値の欠落はエラーです。JST の日付・時間枠は独立した列に保持し、時点は UTC の Parquet TIMESTAMP_MICROS とします。時刻だけの列は HH:MM:SS、ID 配列は配列のまま保存します。

## AWS Emulator で照合する

[Stage 2 の準備](loop-harness.md#stage-2-を手元で再現する)に従います。Linux で実行し、テレメトリを無効にした一時プロセスとその回の認証情報、CA を使います。

```sh
make setup-emulator
make verify-emulator
make logs-emulator
```

既存の API の試験に続いて、収集用 Lambda のビルド、CDK synth、合成版の生成、S3 への Silver 投入、Glue 登録、Athena CTAS を実行します。各表を主キー順に読み、列順・行数と値を比較します。時点は UTC を JST と照合し、浮動小数点の絶対許容差は 1e-8 です。Emulator では式の真偽値に 0/1 も返るため、論理型の列だけで受け付けます。比較は NextToken を最後までたどり、全ページを対象にします。続く TypeScript 実行処理の検証では、版の再実行、照合失敗時の現行保持、競合拒否、旧版への切り戻しも確認します。

照合した配信マニフェストの SHA-256 を公開処理に渡します。S3 では既存の同名オブジェクトを上書きせず、同一内容のみ再利用します。保存した JSON を読み直して検証し、初回は If-None-Match、更新は呼び出し元が取得した現行版の ETag を If-Match に指定して切り替えます。切り戻しは [activateVersion](../src/analytics/publish.ts) に旧版名と現行 ETag を渡し、保存済みの検証記録と全表を再確認します。競合時は最新のポインターを確認し、別の更新を上書きしません。

実行結果は `.artifacts/emulator/<実行ID>/analytics-compare.log` に残ります。Emulator 1.0.1241 は Zstandard の読み取りで失敗したため、この処理には Snappy を使います。空間結合の上限処理には CASE、時刻の秒換算には固定桁の部分文字列を使います。既存の DuckDB・旧 Fabric 用出力は変更しません。

Emulator 1.0.1246 は DATE / TIMESTAMP の結果メタデータを `varchar`、一部の真偽値の式を `integer` と返すため、Emulator 実行時だけこの表現を受け付けます。値は厳密に照合し、実 AWS の列型検証は変更しません。同版の JSON CAST は非空配列で `0` を返すため、合成試験ドライバーだけで既知の配列列を直接読み、単純な ID 配列であることを検査して JSON 化します。東京では通常の配列投影 SQL を使い、市電の有効サービス ID を含めて照合しました。検証ログには元の SQL と Emulator で実行した SQL の両方を記録します。

## 独立した収集スタック

[分析用 CDK](../infra/cdk/analytics.ts) は #45 の独立した収集処理で、スケジュールの初期状態は DISABLED です。現在の日次予測が同じ人流を収集しているため、**#96 ではこのスケジュールを有効にしません**。以下は独立収集処理の仕様です。実データの集計には [既存台帳の入力手順](aws-analytics-real-data.md#取得済みの入力を固定する)を使います。新規有料リソースの作成と実データの移送は既存の承認手順に従います。

- 初回は [#29 の取得台帳](passages-update.md) と原本を照合し、日付ごとに `bronze/originals/<SHA-256>.csv` と `bronze/receipts/<日付>/<地点>/` の順で引き継ぎます。原本のハッシュが異なる場合は取得を停止します。日付ごとの呼び出しには対象日の翌日 03:30 JST に相当する `scheduledAt` を指定します。例えば 2026-05-01 の再開は `{"scheduledAt":"2026-05-01T18:30:00Z"}` です。既に取得が完了した地点はスキップします。
- 定期実行は毎日 03:30 JST に前日分を収集し、2〜3 日前に最終応答が 404 だった地点だけを再照会します。訂正確認は対象日を指定して `refresh: true` で実行します。以前の原本と台帳は保持します。収集元は人流のみで、気象・GTFS・イベントは各ソース担当の出力を使います。
- Scheduler の配信失敗と Lambda の非同期実行失敗はそれぞれ再試行 1 回、最大経過時間 30 分です。HTTP は [既存の取得処理](../src/passages/fetch.ts) に従い再試行は最大 3 回です。Lambda は 6 分のうち最後の 60 秒を保存用に残し、途中停止時も完了した分を保存します。
- 停止は CloudFormation 出力の ScheduleName を使い、EventBridge Scheduler で対象を無効化します。実行中の処理と再試行の終了をログで確認し、追加実行がないことを確認します。再開前に台帳と原本の整合性を確認します。

## 費用と実環境に残す確認

通常の非公開 S3 を使い、S3 Tables は不要です。専用ワークグループ `toyama-pulse-analytics` はクエリごとに 100,000,000 バイトのスキャン制限を設定します。クエリ結果の `query-results/` は 7 日で期限切れとなり、原本と公開版には適用しません。CTAS の出力先は空である必要があるため、失敗後は新しい版名で再処理します。[Athena CTAS の制約](https://docs.aws.amazon.com/athena/latest/ug/create-table-as.html)

[Athena 料金例](https://aws.amazon.com/athena/pricing/)の 5 USD/TB で、仮に 100 MB を 4 回、30 日間毎日スキャンすると、12 GB で月約 0.06 USD です。これは集計分の試算です。検証クエリ、最低課金量、再試行、S3、Glue、Lambda、ログなどを含む実際の東京の費用と停止条件は配備前に確認します。

Stage 2 で確認する配信版は DuckDB 出力と Athena 結果が全件一致した合成版です。東京の合成入力による [#14 の試験](aws-rehearsal.md#東京での合成データ試験)と、実データの継続運用は分けて扱います。12 月の実データの投入・後続更新・照合・復旧と費用は [#96 の実行記録](aws-analytics-real-data.md#東京での実行記録)を参照してください。
