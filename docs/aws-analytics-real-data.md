# 既存の実データを集計する

[#96](https://github.com/nuance-sudo/buri-hackathon/issues/96) の入力・実行手順。東京での[実行記録](#東京での実行記録)には、初回と新着反映後の対象範囲、照合結果、費用をまとめた。[合成入力の検証](aws-analytics.md) · [設計判断](adr/0008-aws-hackathon.md)

## 取得済みの入力を固定する

人流の正本は既存の日次処理が保存する `forecast/state.zip` と、その取得台帳である。分析処理は台帳を読み取り、外部から同じ CSV を再取得しない。[独立した 03:30 の収集スタック](../infra/cdk/analytics.ts) は無効のままにする。

| 入力 | 使用するデータ | 足りない場合 |
| --- | --- | --- |
| 人流 | [#29 の台帳](passages-update.md)の `bronze/receipts/` と `bronze/originals/`。対象時点までに受領した有効版を選ぶ | 未照会、404、取得エラー、指標なし、値の欠測を入力報告に残す。404 と計測された 0 は別扱い |
| 地点 | 版とハッシュを固定した参照マスター。対象カメラを明示する | 不明な地点 ID はエラー |
| 暦 | `{ "dates": [...], "national_holidays": [...] }`。採用した休日資料の出典・版を付け、対象日を `dates` にすべて列挙する | 対象日を網羅しない入力はエラー。休日不明を平日として補完しない |
| 気象 | 保存済みの公式 JMA obsdl CSV と取得記録。同一観測所・主系列を使う | 対象時台・項目の不足を記録し、Gold の結合値を NULL にする。`etrn` や予報で埋めない |
| GTFS | 取得記録と一致する完全 ZIP。`trips.txt` と `stop_times.txt` が必要 | 未提供・有効版なしを記録する。最新ダイヤを過去へ延長しない |
| イベント | 出典付きの調査マスター、または既存 `RawEvent[]` 形式 | 未提供、対象外の比較日・カメラを記録する。未収録を「開催なし」と解釈しない |

日次の ZIP は同じ GET で返った ETag / VersionId と取得したバイト列の SHA-256 を控え、新しい作業ディレクトリへ展開する。取得台帳には書き戻さない。集計中に更新される正本を直接編集しない。過年度を併用する場合も、[既存の移行処理](passages-update.md)で原本と台帳のハッシュを照合したコピーを使う。

配信用 `preview.zip` は表示のために品質処理されており、全ソースの原本ではない。日次 ZIP の予測結果、実測の気象、予報を取り違えない。気象の積算値は時刻を一時間前の枠に割り当てるため、最終日の 23 時台に必要な翌日 00 時の原本も確認する。

気象入力を省略した場合、Gold の気象値は NULL、観測所は `not_supplied` とし、出典欄は `analytics-input-selection` の設定記録を参照する。この記録は「気象を提供していない」という入力選択を表し、気象を取得した記録ではない。GTFS の未提供も同じ設定記録と入力不足一覧で確認できる。

## 入力設定

[型と検査](../src/analytics/real-input.ts)は `RealInputConfig` と `InputFile` に定義している。設定ファイルと原本は `.artifacts/` など Git 対象外の場所に置く。パスは設定ファイルの位置から解決する。

必須項目は `format: "toyama-analytics-input-v1"`、`mode: "real"`、`range: { from, to }`、`asOfJst`、`recordedAtJst`、`cameraIds`、`passagesRoot`、`locations`、`calendar`。日付は `YYYY-MM-DD`、取得締切は `+09:00` の ISO 時刻を使う。`recordedAtJst` は設定を確定した日時であり、元データの取得時刻とは区別する。

各 `InputFile` には次を指定する。

| 項目 | 内容 |
| --- | --- |
| `path` / `sha256` | 保存済み原本と、取得記録で確認した SHA-256 全 64 桁 |
| `sourceId` / `datasetVersion` | データ系列と個別ファイルの版。同じ系列の複数の日別原本は異なる版にする |
| `fetchedAtJst` | 取得記録の日時。ファイルの更新日時や推測で置き換えない |
| `sourceName` / `sourceUrl` | 提供者と取得・出典 URL |
| `licenseNote` / `attributionText` | 利用条件と出典・加工表示 |
| `dataClassification` | 地点は `estimated`、暦は `administrative_plan`、気象は `observed`、GTFS とイベントは `scheduled` |
| `httpStatus` / `ingestionOptions` | 任意の取得時の HTTP 200 と POST パラメータ等。応答を記録していなければ省略し、成功した HTTP 取得を捏造しない |

任意入力の形は `weather: [{ file, format: "obsdl", stationId, stationName }]`、`transit: [{ uid, file }]`、`events: file`。`file` は上記 `InputFile`。合成データの区分や参照座標、ハッシュ不一致、取得締切より後の入力、自然キーの重複は実入力の処理で拒否する。

初回は、原本と台帳を確認できるひと月以下の範囲から処理時間・メモリ・スキャン量を測る。同梱の気象原本だけでは人流台帳や完全 GTFS がそろわない。利用可能な入力が少ない範囲もビルドできるが、欠けた入力は `input.gaps` と各表の `tableCoverage` に残る。

## ローカルで集計する

`ANALYTICS_BUCKET` は承認済みの分析スタック出力 `BucketName` とする。次は AWS に接続せず、入力検査、Silver 8 表、同じ SQL による DuckDB の Gold 4 表、原本・台帳、照合用 JSON を生成する。

```sh
npm ci
npm run build
ANALYTICS_VERSION="real_$(date -u +%Y%m%d_%H%M%S)"
PUBLISHED_AT_JST=$(TZ=Asia/Tokyo date +%Y-%m-%dT%H:%M:%S+09:00)
npm run analytics:build -- \
  --input .artifacts/analytics-input/input.json \
  --output ".artifacts/analytics/$ANALYTICS_VERSION" \
  --version "$ANALYTICS_VERSION" \
  --bucket "$ANALYTICS_BUCKET" \
  --published-at-jst "$PUBLISHED_AT_JST"
```

版名・公開時刻はその実行で固定する。同じコマンドの再実行は全ファイルのハッシュを照合し、同一版を再利用する。別の入力を同じ出力先へ上書きしない。採用した入力が変わると `inputFingerprint` が変わる。締切だけを進めて採用原本が変わらなければ指紋は同じになるが、実行の締切・取得記録は保持する。

`objects/runs/<版>/manifest.json` に対象範囲、入力指紋、欠けた入力、全表の件数・主キー・型・ハッシュを保存する。同じディレクトリの `plan.json` と `sql/*.sql` が Glue 定義・CTAS とその実行順である。S3 上の原本はハッシュで共有し、`bronze/batches/<版>/` にはその版の取得台帳・入力報告を置く。

## 東京の既存リソースで実行する

2026-12-16 に `ToyamaPulseRealAnalytics` を CloudFormation で作成した。以降の更新ではこのスタックを使う。既存の日次予測用バケットを分析の出力先に指定しない。

実 AWS の実行前に、対象アカウント、バケット、ワークグループ、実データ移送の範囲を確定する。新規有料リソースの作成には [AGENTS.md](../AGENTS.md) の事前承認を適用する。この CLI はバケット、ワークグループ、IAM、Lambda、Scheduler を作成しない。版別 Glue DB・表の登録、S3 保存、Athena クエリには料金が発生し得る。

実行先は東京 `ap-northeast-1` に固定。対象バケットの所有者、リージョン、パブリックアクセスブロック全 4 項目、Athena engine 3、クエリ単位のスキャン上限を確認してから書き込む。CTAS の `external_location` と競合するワークグループの結果保存先強制は使わない。[AWS の CTAS 制約](https://docs.aws.amazon.com/athena/latest/ug/create-table-as.html)

既存の分析用リソースがない場合は、[収集を持たない CDK](../infra/cdk/analytics-data.ts)の作成対象を先に確認する。東京の非公開・暗号化・版管理あり S3 1 個、専用 Athena ワークグループ 1 個と S3 の TLS ポリシーだけを定義し、Lambda・Scheduler・IAM ロールを追加しない。バケットとワークグループはスタック削除時にも保持する。以下はテンプレート生成のみで、デプロイしない。

```sh
npm --prefix infra/cdk ci
npm --prefix infra/cdk run build
npm --prefix infra/cdk run synth -- --app 'node dist/analytics-data.js' \
  --output ../../.artifacts/analytics-data.cdk.out
```

バケット・ワークグループを承認後に用意したら、CloudFormation 出力の `BucketName` と `WorkGroupName` を使う。同名ワークグループが既にある場合は、新規作成せず既存の設定と利用範囲を確認する。クエリ結果だけを 7 日で失効させ、原本と検証済みの版は別途保管期間を判断する。

一時資格情報は実行端末のモード 0600 のファイルから明示的に渡す。STS 形式の `Credentials` オブジェクト、または `accessKeyId` / `secretAccessKey` / `sessionToken` / `expiration` を受け取る。親プロセスの `AWS_*` 設定を破棄し、実アカウントを STS で照合する。鍵を入力設定・ログ・Git に保存しない。

対象プロファイルで AWS CLI にログインし、承認済みの `ANALYTICS_ACCOUNT_ID` とビルド時の変数を指定する。次の関数は実行ごとにスタックの出力を照合し、一時資格情報を終了時に削除する。

```sh
run_toyama_analytics() (
  set -eu
  umask 077
  export AWS_REGION=ap-northeast-1
  test "$(aws sts get-caller-identity --query Account --output text)" = "${ANALYTICS_ACCOUNT_ID:?}"
  bucket=$(aws cloudformation describe-stacks --stack-name ToyamaPulseRealAnalytics \
    --query "Stacks[0].Outputs[?OutputKey=='BucketName'].OutputValue | [0]" --output text)
  test "$bucket" = "${ANALYTICS_BUCKET:?}"
  credentials=$(mktemp)
  trap 'unlink "$credentials"' EXIT
  aws configure export-credentials --format process > "$credentials"
  npm run analytics:run -- --real-aws --account-id "$ANALYTICS_ACCOUNT_ID" \
    --credentials-file "$credentials" --bucket "$bucket" --workgroup toyama-pulse-analytics \
    --max-query-scan-bytes 100000000 --max-total-scan-bytes 1600000000 "$@"
)

run_toyama_analytics --bundle ".artifacts/analytics/${ANALYTICS_VERSION:?}"
```

実行は Silver の登録、Gold 4 本の CTAS、12 表の照合の順。照合は [GetQueryResults の NextToken](https://docs.aws.amazon.com/athena/latest/APIReference/API_GetQueryResults.html) を最後までたどり、先頭ページのヘッダーだけを除く。列名・順番・型・行数・自然キー・全セルを確認する。[Athena engine 3 の時刻精度](https://docs.aws.amazon.com/athena/latest/ug/engine-versions-reference-0003.html)に合わせ、分析用 Parquet の書き出し時にミリ秒未満を切り捨てる。入力版の選択と Bronze の取得記録はマイクロ秒精度を維持する。時点は UTC と JST の同一時刻、浮動小数点は絶対差 `1e-8` 以内。配列は SQL で JSON 文字列へ変換してから比較する。

全表が一致した場合に `runs/<版>/athena-verified.json` を保存し、最後に `snapshots/current.json` を ETag 条件付きで切り替える。クエリ ID、SQL、スキャン量、概算費用、照合ページ数と件数、成功・失敗はローカルの報告と `runs/<版>/athena-attempts/` に残す。分析版のポインターは、稼働中の地図・予測・配信用 ZIP の切替には使わない。

## 日次分析の運用

東京の `ToyamaPulseDailyAnalytics` が既存の [予測の取得処理](forecast-daily.md)と [08:40 の地図更新](aws-preview.md)の後、毎朝 09:10 JST に [分析 Lambda](../src/analytics/daily.ts) を起動する。対象は前日までの 11 日間、全 27 地点。予測スタックの観測日上限 `Through=2027-01-09` に合わせ、1 月 11・12 日は 12 月 30 日〜1 月 9 日の遅着・訂正を再確認する。最終起動は 2027-01-12 09:10 JST。延長時は取得側の期間、[分析の上限](../src/analytics/daily-input.ts)、暦と [Scheduler の期限](../infra/cdk/analytics-daily.ts)を一緒に見直す。

1. 実行ロールは予測用 S3 の `forecast/state.zip` だけを読み取る。1 回の GET で取得した版の最終更新秒の末尾を締切とし、人流の原本と取得台帳だけを展開する。圧縮 64 MiB、対象の展開後合計 128 MiB を超えたら停止する。
2. 地点・暦・気象・GTFS・イベントは分析用 S3 の固定版を使う。暦は保存済みの内閣府 CSV から 2026-12-01〜2027-01-12 を生成し、元日と成人の日を含めた。気象などの収録範囲は自動で広がらない。原本を更新するときは取得記録と利用条件も確認し、下記の入力設定を差し替える。
3. 台帳の全 297 地点日を検査する。404 と指標なしは取得済みの欠測とする。未取得・通信エラー・不正 CSV、末日の全地点未着、現行版からの締切や期間の後退、重複期間に採用済みの地点日の実測消失では公開しない。
4. 同じ入力なら配信ファイルと現行版を再検査し、追加クエリなしで終了する。変更時は実行ごとに別の `daily_観測終端日_識別子` を割り当てる。全 12 表の一致と、開始時点の ETag を条件に分析用の現行版だけを切り替える。取得や地図の配信には書き込まない。

### 配備と停止

[データ用スタック](../infra/cdk/analytics-data.ts)と検証済みの初回版が必要。Linux x64、Node.js 24 でルートと `infra/cdk` の依存をロックファイルから準備する。東京の実行先アカウントと一時認証を確認する。

```sh
npm run build
npm run analytics:daily
npm --prefix infra/cdk run build
node --test infra/cdk/dist/analytics-daily.test.js
npm --prefix infra/cdk run synth -- --app 'node dist/analytics-daily.js' --output ../../.artifacts/daily.cdk.out
```

- `dist/analytics-daily/function.zip` を分析用 S3 の `daily-code/<CodeSha256>.zip` に置く。入力設定から `locations`、`calendar`、`weather`、`transit`、`events` を抜き出した JSON は `daily-input/<InputSha256>.json` に置く。各原本の `path` は英数字・ハイフン・下線のファイル名に拡張子 json / csv / zip を付ける。保存先は `bronze/originals/<sha256>.<拡張子>`。いずれも内容の SHA-256 の小文字 16 進表記を使い、既存キーは上書きしない。
- 初回は生成した `ToyamaPulseDailyAnalytics.template.json` を CloudFormation で配備する。`CAPABILITY_IAM` と `ForecastBucket`、`AnalyticsBucket`、`CodeSha256`、`InputSha256`、`Enabled=false` を指定する。既存配備を変更する場合は先に停止し、実行中の処理がなくなってから対象パラメーターを更新する。
- 停止は次の例で `Enabled=false` に変更する。再開も同じテンプレートで `Enabled=true` に変更する。スタック更新後、出力 `ScheduleName` を使い `aws scheduler get-schedule` で状態を確認する。停止しても開始済みの処理は継続する。

```sh
export AWS_REGION=ap-northeast-1
stack=ToyamaPulseDailyAnalytics
aws cloudformation deploy --stack-name "$stack" --capabilities CAPABILITY_IAM \
  --template-file .artifacts/daily.cdk.out/ToyamaPulseDailyAnalytics.template.json \
  --parameter-overrides Enabled=false --no-fail-on-empty-changeset
```

### 失敗時と再実行

管理者は 7 日保持の CloudWatch Logs で `status`、対象日、行数、スキャン量または失敗工程 `phase` を確認する。Scheduler の送信と Lambda の関数エラーの再試行は 0 回。遅延 30 分超のイベントは拒否する。追加の通知は設定していない。

- `coverage` なら地点・日付・状態と予測側の取得結果を確認する。直近 3 日分は次の取得後に再検査する。古い欠損は 11 日の窓を外れるまで更新を止め得るため、取得担当が [対象日だけを補う手順](passages-update.md)で隔離コピーを検証する。正本は予測側の復旧手順で扱い、分析から書き戻さない。
- `athena-and-publish` なら非公開の `runs/<版>/athena-attempts/` と Athena の履歴を照合し、残ったクエリを停止して現行版を確認する。強制終了時は記録が残らない場合がある。失敗した版は再利用しない。
- 原因を解消してから次のコマンドで当日分を試運転する。実際に公開まで進むため、並行実行を避ける。関数エラーがなく、出力が `published` または `unchanged` で、S3 の現行版と一致することを確認してから再開する。

```sh
fn=$(aws cloudformation describe-stacks --stack-name "$stack" \
  --query "Stacks[0].Outputs[?OutputKey=='FunctionName'].OutputValue | [0]" --output text)
aws lambda invoke --function-name "$fn" --cli-read-timeout 660 \
  --cli-binary-format raw-in-base64-out --payload '{}' .artifacts/daily-result.json
```

## 後続更新・停止・復旧

運用担当はリポジトリ管理者。通常は日次分析に任せる。手動で対象期間を変更したり旧版へ戻したりするときは、先に日次分析を停止し、既存台帳の最終取得状態と対象範囲を確認する。

後続更新は、実際に到着した原本または訂正を含む新しい入力版で行う。初回と後続の `inputFingerprint`、対象地点日、件数、照合結果を比較する。同じ原本の再照会や合成訂正は、実データの後続更新の実績に数えない。各版は入力設定の対象範囲を全件再集計するため、遅着・訂正の対象日をその範囲に含める。対象範囲外の過年度を更新したことにはならない。

- **同じ候補の再実行**：検証済み記録とバンドルが一致し、現行も同じ版なら再クエリせず終了する。
- **集計・照合失敗**：現行版を保持する。実行中のクエリは停止し、失敗記録を確認する。未完了の CTAS がある版は使い回さず、新しい版名と空の出力先で再実行する。
- **公開競合**：別の更新が先にポインターを切り替えたら上書きしない。最新の版と ETag を確認して、採用する検証済み版を選び直す。
- **手動実行の停止**：新しい分析実行を起動しない。実行中なら SIGINT / SIGTERM で停止し、報告にあるクエリ ID の停止を確認する。取得・予測の既存スケジュールは別の運用である。
- **旧版への切り戻し**では、次のコマンドに現在のポインターの ETag を引用符ごと渡す。実 AWS では検証記録とマニフェストを確認し、指定した版の 12 表を Athena で再照合する。照合中に別の操作が現行版を切り替えた場合も条件付き書き込みで拒否する。切替ごとに `activationId` を発行するので、同じ版に戻しても古い ETag は使えない。

```sh
run_toyama_analytics \
  --activate-version "$VERIFIED_VERSION" --expected-etag "$CURRENT_ETAG"
```

切り戻しと復元はそれぞれ最大 12 クエリ。結果は `runs/<版>/activation-attempts/` に残る。切替後に `snapshots/current.json`、対応する `pulse_<版>` データベース、12 表と入力範囲を照合する。失敗版の削除は調査・記録の退避後に対象の版だけへ行い、現行・旧版の原本や共有ハッシュを巻き込まない。

## 費用と完了記録

既定では 100 MB/クエリ、16 本、実行全体で 1.6 GB のスキャン枠を設定する。次のクエリの上限を確保できなければ開始しない。ワークグループの上限超過による停止でも料金が発生し得るため、請求額の保証ではない。[スキャン量の制御](https://docs.aws.amazon.com/athena/latest/ug/workgroups-setting-control-limits-cloudwatch.html)

[Athena の料金例](https://aws.amazon.com/athena/pricing/)の 5 USD/TB、最低 10 MB/クエリ・MB 単位の切り上げを使って実績を概算する。上記スキャン枠を全部使う場合は約 0.008 USD/回、30 回で約 0.24 USD のクエリ分。S3、Glue、転送、ログ、実行ホスト、税・為替は含めない。[東京の料金表](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonAthena/current/ap-northeast-1/index.json)と請求明細を確認し、分析分が月 250 円の目安に近づいたら追加実行を止める。特に S3 の原本・版別データの累積とリクエスト件数を確認する。

日次関数は 2,048 MB、タイムアウト 600 秒、予約同時実行なし。[東京の Lambda 料金表](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSLambda/current/ap-northeast-1/index.json)の x86 第 1 段階 0.0000166667 USD/GB 秒では、30 回すべて 600 秒なら計算料は約 0.60 USD。Athena のスキャン枠を毎回使い切ると 2 項目で約 0.84 USD。無料枠、リクエスト、追加の一時領域、Scheduler、再実行、前述の保管料等を含まない。月 250 円は運用目安で、自動停止する予算設定はない。

## 東京での実行記録

2026-12-16（JST）に Studio から `analytics:build` と `analytics:run` を手動で実行した。集計期間は両版とも 2026-12-05〜15、地点は 01〜27。日次予測の S3 に保存されていた異なる時点の `forecast/state.zip` を順に使った。この段階では定期起動を使わず、その後に日次分析へ移行した。

| 対象 | 初回 `real_20261216_a` | 更新 `real_20261216_b` |
| --- | --- | --- |
| 台帳の保存日時（JST） | 12/15 21:11:01 | 12/16 12:10:44 |
| ZIP の SHA-256 先頭 16 桁 | `c601dbe21cea4799` | `f6cb15746eb3be5e` |
| 入力指紋の先頭 16 桁 | `098f5073f442291c` | `9cc7af7a77a38ce9` |
| 人流の採用地点日 | 270、15 日分は未取得 | 297、15 日分が新着 |
| Glue データベース | `pulse_real_20261216_a` | `pulse_real_20261216_b` |
| 地点 / 日時 / 出典 | 69 / 264 / 282 | 69 / 264 / 309 |
| 人流 / 市電予定 / 気象 | 6,480 / 10,296 / 73 | 7,128 / 10,296 / 73 |
| イベント / 開催枠 | 0 / 0 | 0 / 0 |
| 人流・気象結合 / 曜日時間帯 / 電停アクセス / イベント比較 | 6,480 / 4,536 / 1,053 / 0 | 7,128 / 4,536 / 1,053 / 0 |
| 12 表の照合 | 29,533 行一致 | 30,856 行一致 |

両版で既存の人流 6,480 行は同一。新着の 648 行中 624 行が `ok`、1 地点の 24 行は終日ゼロで注記のない `all_zero_unannotated`。分析表には元の値と品質フラグを保存し、地図の欠測処理とは区別する。

- 地点と暦は `toyama-2026-full-v1` の取得記録を参照した。元の暦の日付列が 12/5 で終わるため、保存済み内閣府 CSV と 2026 年の祝日 18 日が一致することを確認し、12 月の日付を列挙した `toyama-2026-dec-v1` を作成した。
- 富山地方鉄道の GTFS は `0abf15c1-4fed-4f52-817a-79ca7a70cf20`（2026-03-14〜2027-03-13 有効、CC0）。39 電停の予定を全日で集計した。
- 富山観測所 47607 の保存済み 12 月 obsdl は 12/5 の気温・降水量・日照各 24 枠と 12/6 の 00 時の気温だけが対象範囲に入った。以降の実測と雪の不足は `input.gaps` に残した。対象期間に[調査マスター](../data/samples/toyama-events-weather/events_master.json)の収録イベントはなく、実イベントを含む比較は未検証。

### クエリと復旧の記録

12 月 16 日の各操作を東京の専用ワークグループ `toyama-pulse-analytics` で実行した。末尾の a、b は上表の版を示す。

| 時刻（JST） | 操作と結果 | クエリ数 | スキャン（バイト） | Athena 概算（USD） |
| --- | --- | ---: | ---: | ---: |
| 12:29:42〜12:31:31 | a を公開 | 16 | 321,607 | 0.00080 |
| 12:31:57 | a の再実行で変更なし | 0 | 0 | 0 |
| 12:32:02〜12:33:55 | b を公開 | 16 | 343,359 | 0.00080 |
| 12:34:04 | b の再実行で変更なし | 0 | 0 | 0 |
| 12:34:11 | 古い ETag を拒否し b を維持 | 0 | 0 | 0 |
| 12:34:17 | 全体枠を 100 MB に絞り、2 本目の開始を拒否して b を維持 | 1 | 5,948 | 0.00005 |
| 12:34:27〜12:34:54 | a の 12 表を再照合して切り戻し | 12 | 236,996 | 0.00060 |
| 12:35:00〜12:35:32 | b の 12 表を再照合して復元 | 12 | 252,868 | 0.00060 |
| 手動分合計 | 復元直後は `real_20261216_b` | 57 | 1,160,778 | 0.00285 |

Athena の `BatchGetQueryExecution` で全 57 ID の成功とスキャン量を照合した。Glue は各版 12 表の名前と S3 参照先、S3 は全 8 件の実行記録と復元後のポインターを読み戻した。確認時点の分析バケットはクエリ結果を含む現行オブジェクト 796 件、91,882,832 バイト。過去版を含む課金容量や確定請求額は未確認。

クエリ ID の一覧は非公開 S3 に保持する。各版の `runs/<版>/athena-verified.json` の `queries` に初回照合時の SQL と ID があり、`athena-attempts/` と `activation-attempts/` に失敗や再実行を含む記録がある。取得コピーの VersionId・ETag・SHA-256 は、`bronze/batches/<版>/receipts.json` の `analytics-input-selection` が指す設定原本の `ledgerSnapshot` に保存した。次回もこの情報を残し、公開前後で `inputFingerprint` と `input.selection` を比較する。

### 日次 Lambda の試運転

2026-12-16 13:07〜13:09 JST に、スケジュール無効のまま関数を直接実行した。同じ 12/5〜15 の 27 地点で、暦を年越し対応版に更新した。`real_20261216_b` から `daily_20261215_72bc82ff3f4b4657` に切り替えた。新着人流の追加はなく、人流 7,128 行を含む 12 表の件数は手動更新 b と同じ。Glue の参照先と Athena の全 16 ID を読み戻し、最大 11 ページ、計 30,856 行が DuckDB と一致した。不足・注意は気象 52 件とイベントの網羅性 1 件。分析側から予測台帳の版を変更していない。

| 実行 | 結果 | スキャン量 | Athena 概算 | Lambda 課金時間 |
| --- | --- | ---: | ---: | ---: |
| 初回 | 16 クエリ、公開成功 | 341,965 バイト | 0.00080 USD | 94.877 秒 |
| 13:09 の再実行 | 定刻イベントと同形式の入力、現行版と ETag を維持 | 0 バイト | 0 USD | 2.779 秒 |

2 回の Lambda 計算料は無料枠適用前で約 0.00326 USD。分析用ポインターの読戻し後に日次起動を有効化した。初回定刻は 12/17 09:10 JST の予定で、上表は定刻起動の実績に含めない。
