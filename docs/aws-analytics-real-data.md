# 既存の実データを集計する

[#96](https://github.com/nuance-sudo/buri-hackathon/issues/96) の入力・実行手順。実データの初回投入と後続更新を東京の実 AWS で確認してから完了にする。ローカル検証や PR のマージだけでは Issue を閉じない。[合成入力の検証](aws-analytics.md) · [設計判断](adr/0008-aws-hackathon.md)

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

次は AWS に接続せず、入力検査、Silver 8 表、同じ SQL による DuckDB の Gold 4 表、原本・台帳、照合用 JSON を生成する。

```sh
npm ci
npm run build
npm run analytics:build -- \
  --input .artifacts/analytics-input/input.json \
  --output .artifacts/analytics/real_20261216_a \
  --version real_20261216_a \
  --bucket "$ANALYTICS_BUCKET" \
  --published-at-jst 2026-12-16T09:00:00+09:00
```

版名・公開時刻はその実行で固定する。同じコマンドの再実行は全ファイルのハッシュを照合し、同一版を再利用する。別の入力を同じ出力先へ上書きしない。採用した入力が変わると `inputFingerprint` が変わる。締切だけを進めて採用原本が変わらなければ指紋は同じになるが、実行の締切・取得記録は保持する。

`objects/runs/<版>/manifest.json` に対象範囲、入力指紋、欠けた入力、全表の件数・主キー・型・ハッシュを保存する。同じディレクトリの `plan.json` と `sql/*.sql` が Glue 定義・CTAS とその実行順である。S3 上の原本はハッシュで共有し、`bronze/batches/<版>/` にはその版の取得台帳・入力報告を置く。

## 東京の既存リソースで実行する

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

```sh
npm run analytics:run -- \
  --real-aws --account-id "$ANALYTICS_ACCOUNT_ID" \
  --credentials-file "$ANALYTICS_CREDENTIALS_FILE" \
  --bucket "$ANALYTICS_BUCKET" --workgroup toyama-pulse-analytics \
  --bundle .artifacts/analytics/real_20261216_a \
  --report .artifacts/analytics-runs/real_20261216_a.json \
  --max-query-scan-bytes 100000000 --max-total-scan-bytes 1600000000
```

実行は Silver の登録、Gold 4 本の CTAS、12 表の照合の順。照合は [GetQueryResults の NextToken](https://docs.aws.amazon.com/athena/latest/APIReference/API_GetQueryResults.html) を最後までたどり、先頭ページのヘッダーだけを除く。列名・順番・型・行数・自然キー・全セルを確認する。時点は UTC と JST の同一時刻、浮動小数点は絶対差 `1e-8` 以内。配列は SQL で JSON 文字列へ変換してから比較する。

全表が一致した場合に `runs/<版>/athena-verified.json` を保存し、最後に `snapshots/current.json` を ETag 条件付きで切り替える。クエリ ID、SQL、スキャン量、概算費用、照合ページ数と件数、成功・失敗はローカルの報告と `runs/<版>/athena-attempts/` に残す。分析版のポインターは、稼働中の地図・予測・配信用 ZIP の切替には使わない。

## 後続更新・停止・復旧

運用担当はリポジトリ管理者。既存の 08:10 の人流取得の完了を確認した後に、固定コピーの取得 → 入力設定の締切・範囲の確認 → ローカルビルド → 実行 → 報告確認の順で、1 日 1 回を基本とする。開始時点では手動実行を使い、確認できた起動方法・実行日時を Issue に残す。時刻だけを見て取得成功と判断せず、台帳の最終取得状態と対象範囲で判定する。

後続更新は、実際に到着した原本または訂正を含む新しい入力版で行う。初回と後続の `inputFingerprint`、対象地点日、件数、照合結果を比較する。同じ原本の再照会や合成訂正は、実データの後続更新の実績に数えない。各版は入力設定の対象範囲を全件再集計するため、遅着・訂正の対象日をその範囲に含める。対象範囲外の過年度を更新したことにはならない。

- **同じ候補の再実行**：検証済み記録とバンドルが一致し、現行も同じ版なら再クエリせず終了する。
- **集計・照合失敗**：現行版を保持する。実行中のクエリは停止し、失敗記録を確認する。未完了の CTAS がある版は使い回さず、新しい版名と空の出力先で再実行する。
- **公開競合**：別の更新が先にポインターを切り替えたら上書きしない。最新の版と ETag を確認して、採用する検証済み版を選び直す。
- **停止**：分析実行を起動しない。実行中なら SIGINT / SIGTERM で停止し、報告にあるクエリ ID の停止を確認する。取得・予測の既存スケジュールは別の運用である。
- **旧版への切り戻し**：保存済みの Athena 検証記録・マニフェスト・全表を再確認してから、最新 ETag を指定する。

```sh
npm run analytics:run -- \
  --real-aws --account-id "$ANALYTICS_ACCOUNT_ID" \
  --credentials-file "$ANALYTICS_CREDENTIALS_FILE" \
  --bucket "$ANALYTICS_BUCKET" --workgroup toyama-pulse-analytics \
  --activate-version "$VERIFIED_VERSION" --expected-etag "$CURRENT_ETAG"
```

切替後に `snapshots/current.json`、対応する `pulse_<版>` データベース、12 表と入力範囲を照合する。失敗版の削除は調査・記録の退避後に対象の版だけへ行い、現行・旧版の原本や共有ハッシュを巻き込まない。

## 費用と完了記録

既定では 100 MB/クエリ、16 本、実行全体で 1.6 GB のスキャン枠を設定する。次のクエリの上限を確保できなければ開始しない。ワークグループの上限超過による停止でも料金が発生し得るため、請求額の保証ではない。[スキャン量の制御](https://docs.aws.amazon.com/athena/latest/ug/workgroups-setting-control-limits-cloudwatch.html)

[Athena の料金例](https://aws.amazon.com/athena/pricing/)の 5 USD/TB、最低 10 MB/クエリ・MB 単位の切り上げを使って実績を概算する。上記スキャン枠を全部使う場合は約 0.008 USD/回、30 回で約 0.24 USD のクエリ分。S3、Glue、転送、ログ、実行ホスト、税・為替は含めない。実際の東京料金・請求明細と既存の月 1,000 円程度の予算を併せて確認し、上限に近づいたら分析の追加実行を止める。

初回と後続のそれぞれについて、日時、起動方法、入力版・取得コピーの識別子、対象範囲・欠けた入力、Silver 8 / Gold 4 の行数と照合、クエリ ID・スキャン量・概算費用、有効化した版を記録する。再実行、失敗時の現行保持、旧版への切り戻しも実 AWS で確認する。**この記録がそろうまで #96 は未完了**である。
