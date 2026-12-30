# 勘ぶり。一般公開版の配信と運用

[公開サイト](https://preview.d3a2i9bda9s18u.amplifyapp.com/) · [再配備](#自動更新を維持した再配備) · [更新確認と復旧](#更新確認と復旧) · [初回構築](#一般公開版の準備)

2026-12-21 に東京の一般公開版へ一本化した。画面は Amplify に手動配備する。分析 API は `KanburiPublic`、会話 API は `ToyamaPulseEventConversationWeb` の Lambda Web Functions で動く。日次予測は `toyama-daily` が担当する。[構成の判断](adr/0008-aws-hackathon.md) · [ログインと当日のゲスト利用](adr/0009-public-access.md)

ログイン後は[会話地図](conversation.md#地図から始める)を使う。地図右下の「まちの動き」から質問でき、上部の「都市プロファイル」から観測地点の詳細を開ける。ローカル版の通常地図や定型質問のモックへの切り替えはない。

## 毎朝の人流更新

- 毎朝 **08:40（日本時間）** に EventBridge Scheduler が専用の更新 Lambda を起動する設定。08:10 の照合後に前日までの実測と、その時点で発行済みの予測を取り込む。昼の補正や遅れて到着した実測は次回の対象となる。会話地図では開いた時点の配信版を使う。更新後のデータを見るには画面を再読み込みする。[日次処理](forecast-daily.md) · [月別取得の API 契約](api-contract.md#地図の人流を月単位で読む)
- 更新専用ロールが日次バケットの `forecast/state.zip` と配信用の固定 ZIP を読み、[更新処理](../src/api/daily-archive.ts)で 12 月 14 日から前日までを毎回再集計する。遅れて到着したデータも取り込める。展示の対象は 2027-01-09 まで。路面電車は同じ GTFS 版の平日・土日祝の 39 電停の時刻別予定を使い、[例外日](../data/samples/chitetsu-tram-gtfs/calendar_dates.txt)の 12 月 31 日は土日祝ダイヤにする。実測気象・イベント・道路などの静的データは更新対象外。
- 元の予測と取得記録のハッシュ、主キー、日付、予測と実測の全時間枠を検査する。予測が発行されていない日は実測のみを扱う。全地点で前日の有効実測がない、評価済みの数値が取得原本と異なる、既存の発行値や有効な観測枠を失うといった場合は更新しない。部分到着では未着の枠をゼロにしない。
- [公開処理](../src/api/refresh.ts)は検証後に非公開の `daily/preview.zip` を ETag 条件付きで置換する。同じ版なら書き込まない。S3 バージョニングで旧版を 7 日間保持する。API は 60 秒ごとに次のリクエストで変更を確認する。ハッシュ不一致や読込失敗時は手元の検証済み版を保持し、初回なら固定 ZIP を使う。API に日次台帳の権限はない。
- 最後の起動予定は 2027-01-12 08:40。終了日時は同日 10:00（UTC 01:00）で、日次予測の撤収前に起動を終える。自動停止後も配布済みの版は読める。スケジュール自体と更新 Lambda はスタックの撤収時に削除する。延長時は予測の運用期限、対象日、祝日と GTFS の適用期間を一緒に見直す。

### 更新確認と復旧

CloudFormation の出力 `RefreshFunctionName` から更新 Lambda を特定する。CloudWatch の Errors と 7 日保持のログで `through`（実測対象日）、`version`、`changed` を確認する。認証済みの `/health` の `x-snapshot-version`、`/pedestrian-dates` の最終日と `/forecast` の実測を照合する。スタック出力 `SnapshotVersion` は固定の復旧版。配信中の版は日々変わる。

異常時は対象スタックの `RefreshSchedule` を無効化し、実行中の更新が終わってから調べる。未着・台帳側のエラーなら次の照合後に更新 Lambda を空の JSON で再実行する。配信を戻す場合は S3 のバージョン履歴から検証済み ZIP を選び、保存済み SHA-256 と照合する。現在の ETag を条件に同じキーへ `sha256` メタデータ付きで保存し、60 秒以上待って版を確認する。復旧後に再有効化する。台帳自体は上書きしない。

### 自動更新を維持した再配備

東京の `KanburiPublic` で、過年度と 2026-12-19 までの実測を含む確認済み ZIP を固定版に指定する。下記の `sha` は固定版の `TOYAMA_SHA256`、`daily_bucket` は同じアカウントの `toyama-daily` の出力 `Bucket`。初期化時のみ固定 ZIP と同じ内容を `daily/preview.zip` に `If-None-Match: *`、メタデータ `sha256`、SHA-256 チェックサム付きで置き、読み戻して検証する。既存の自動更新版を初期化し直さない。

```bash
npm run build
npm run build:lambda -- --toyama
npm run map:web
npm --prefix infra/cdk run build
node --test infra/cdk/dist/preview.test.js
npm --prefix infra/cdk run synth -- -c deployMode=public \
  -c toyamaSha256="${sha:?}" -c dailyBucket="${daily_bucket:?}"
(cd infra/cdk && ./node_modules/.bin/cdk deploy --app cdk.out KanburiPublic)
```

公開版の `ApiEndpoint` は東京の分析用 Web Function、`MapRevision` はそのリビジョン。画面の `VITE_API_ORIGIN` にはこのエンドポイントを使う。会話用の `VITE_CONVERSATION_ORIGIN` は別のまま維持する。配備後は許可 Origin からの OPTIONS とログイン後の一括応答、未認証と開催期間外ゲストの拒否を確認する。

- `npm run map:web` は lockfile に従って Linux Arm64 用 DuckDB を一時ディレクトリに用意し、[HTTP サーバー](../src/api/map-web.ts)を含む配備用コードを生成する。更新関数は Linux x64 のまま。
- 認証方式は ApplicationManaged。関数で Origin と Cognito の署名・発行元・クライアント・トークン種別・スコープを確認する。[ゲスト制限](adr/0009-public-access.md)はサーバー時刻で判定する。認証に失敗する要求でも実行費が発生しうる。最大 2 環境、各 4 件同時、エンドポイント上限は毎秒 100 件。緊急停止は分析用 Web Function のエンドポイントの上限を 0 にする。
- [配信版ごとのキャッシュ](../src/api/map-cache.ts)は、gzip 対応の `GET /map-bootstrap` でクエリなしの成功応答を再利用する。ブラウザーには no-store を返す。各環境では 60 秒ごとに次の要求で日次 ZIP を確認し、新しい版を開けたら交換する。処理中の旧版は最後の読み取りが終わってから閉じる。日次版の読込に失敗した場合は検証済みの版を維持し、初回に限り固定版を読み込む。

`dailyBucket` を省いた再配備ではスケジュールと更新関数を撤収し、API を固定版に戻す。旧環境の配備手順や初回用の手順を稼働中の自動更新環境にそのまま適用しない。

### 画面だけを更新する

公開版のスタック出力を使い、[一般公開版の準備](#一般公開版の準備)の手順 2 と 3 で環境変数を設定する。既存の会話 API を使うときは手順 3 の `ConversationOrigin` の取得だけでよい。手順 4 と 5 で画面を配備し、通常日の初回と再訪で分析用の `GET /map-bootstrap` が各 1 回になることを確認する。認証、公開期間の確認、静的ファイルは別に数える。

### 公開するイベントの更新

公開版の画面をビルドした後、ZIP を作る前に毎回実行する。リポジトリのルートで `npm run build` を済ませ、公開する日程・会場・出典を確認した受付 JSON（v2）だけを指定する。原本は配信ディレクトリと Git に置かない。

```sh
node dist/events/public-feed.js /private/grok-web.json /private/grok-x.json
```

生成先は `apps/web/dist/assets/map-events.json`。イベントを更新しない場合は前回確認した同ファイルを同じ場所に入れる。配備後は [公開 JSON](https://preview.d3a2i9bda9s18u.amplifyapp.com/assets/map-events.json) と生成物を照合し、カレンダーと会場の概要を確認する。地図は初回と15分ごとに取得し、通信に失敗すると直前の表示を維持する。[公開範囲と更新方針](adr/0010-event-intake.md#公開版のイベント表示)

## 一般公開版の準備

[公開期間と利用上限](adr/0009-public-access.md)に従う。以下は独立した公開版用。新規リソースと継続費用の承認、実測データの加工・公開条件と掲載範囲の確認を済ませてから配備する。旧チーム版は再作成しない。

1. 以下は初回構築専用。稼働中は [自動更新を維持した再配備](#自動更新を維持した再配備) を使う。公開可能な固定 ZIP を[固定 ZIP の作成と照合](#固定-zip-の作成と照合)でローカルに作成する。東京で `npm run build`、`npm run build:lambda -- --toyama`、`npm run map:web` と `npm --prefix infra/cdk run build` を済ませ、`npm --prefix infra/cdk run synth -- -c deployMode=public -c toyamaSha256="$sha"` を実行する。`KanburiPublic` を配備し、このスタックの `SnapshotBucketName` のみに固定 ZIP を同じキーで登録・照合する。固定 ZIP の照合後に日次 ZIP を初期化し、[再配備手順](#自動更新を維持した再配備)で `dailyBucket` を指定して更新関数を配備する。初回は手動で起動し、[更新結果を確認](#更新確認と復旧)する。通常経路の JWT と当日専用 GET の一覧を確認する。
2. `KanburiPublic` の出力 `WebOrigin`、`UserPoolId`、`ClientId` を順に `WEB_ORIGIN`、`VITE_COGNITO_POOL_ID`、`VITE_COGNITO_CLIENT_ID` に設定する。公開版は CDK で Essentials のマネージドログインにロゴと配色を設定する。従来の CSS 適用手順は不要。配信後はトップページから認可リクエストに `lang=ja` が付き、ログイン・新規登録・パスワード再設定が日本語で表示されることを確認する。チーム版の `preview_output` の値を流用しない。
3. [会話 API](conversation.md#公開版の会話-api)の承認済み `OPENAI_SECRET_ARN` を使う。`TRIAL_TABLE` と `TRIAL_END_MS` を解除し、`PUBLIC_EVENT=burikaigi2027` を設定して `npm run conversation:web` と `(cd infra/cdk && ./node_modules/.bin/cdk synth --app 'node dist/conversation-web.js' ToyamaPulseEventConversationWeb)` を実行する。このスタックを配備し、`ConversationOrigin` を `VITE_CONVERSATION_ORIGIN` に設定する。日次用と当日用のカウンターを新設する。緊急停止時はこの Web Function のリクエスト上限を 0 にする。
   [入力支援 C の追加分析](../tools/conversation-eval/assist-b/answerability.md#aws-で追加分析を試す)は休止中。Decisions の回答可否判定には従来どおり `VITE_ASSIST_ANSWERABILITY=true` を使う。追加分析を再開するときだけ、会話 API で `ASSIST_RESPONSES_ENABLED=true` と `ASSIST_RESPONSES_MODEL=gpt-6-luna`、Web で `VITE_ASSIST_RESPONSES_ENABLED=true` を追加する。Decisions と Responses を利用できる同じキーを使う。
4. [音声入力](conversation.md#音声で入力する)の初回配備では、先に `KanburiPublic` の Amplify カスタムヘッダーを更新する。Web の ZIP だけではクロスオリジン分離が有効にならない。公開版のビルドは Python 3 で Moonshine の GitHub リリース v0.1.6 と日本語 Tiny を取得し、SHA-256 を照合して `assets/` に同梱する。配信後は `window.crossOriginIsolated` が true であること、マイク、地図タイル、ログインからの復帰を確認する。

   `KanburiPublic` の `ApiEndpoint` と `LoginOrigin` を `VITE_API_ORIGIN` と `VITE_LOGIN_ORIGIN` に設定し、上の `VITE_*` をエクスポートしたシェルで `VITE_PUBLIC_SITE=true VITE_MAP_BOOTSTRAP=true VITE_DIRECT_SPANS=true VITE_CONVERSATION_TRACE=true npm --prefix apps/web run build` を実行する。[イベントを更新](#公開するイベントの更新)し、`apps/web/dist` の `index.html` と `assets/` を ZIP にし、同スタックの `WebAppId` の `preview` ブランチに手動配備する。
   [公開版のテスト記録](conversation.md#公開版のテスト記録)を有効にする場合は、先に `POST /test-log` 対応の会話 API を配備する。停止するときは `VITE_CONVERSATION_TRACE=false` で再ビルドして配備する。開いたままの画面も含めて受け付けを止める場合は、画面の切り戻し後に会話 API も対応前の版に戻す。
   [会話の直接選択](conversation-routing.md#公開版で原文の語句を選ぶ経路)を更新するときは、先に既存の会話 Web Function に辞書を含むコードを配備する。既存の Origin、Cognito、利用枠、シークレットと旧画面用の再判定設定は維持する。配信後は通常の URL でビルドと配信ファイルを照合する。切り戻しは直前の画面 ZIP を先に再配信する。旧画面は新しい API でも動く。必要なら続いて直前の会話 API を配備する。
5. [通常日の入口](images/kanburi-entry-1280.png)からメール登録・確認・ログイン・再ログイン・ログアウトを試し、未認証で地図と AI を利用できないことを確認する。[当日の入口](images/kanburi-entry-390.png)は新しいブラウザーで「地図を開く」から質問まで確認する。公開停止時は画面だけでなく公開 API も止める。公開用ユーザープールはスタック削除後も保持する設定のため、利用者データの管理を継続する。

### 固定 ZIP の作成と照合

[富山市の利用条件](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html) と [地理院タイルの表示条件](https://maps.gsi.go.jp/help/use.html) に沿って出典を地図に表示する。[座標](../data/reference/README.md) は公開資料に基づく参照位置。人流は延べ通過数、電車は GTFS の予定発車数。[MESH＋](data-mesh-plus.md)・[都市構造](data-urban-structure.md) の集計のみを含める。元の道路データや KML、取得 CSV、予測台帳は含めない。外部利用者への権限付与と統合データの外部配布は利用条件を再確認してから判断する。

Linux x64 でルートから実行する。東京の公開版の AWS アカウントを確認し、Fabric v2、#32・#33 の Gold をローカル手順の位置に用意する。気象は気象庁 obsdl 由来の版に限る。発行済み予測を含める場合は `FORECAST_ROOT` にローカルで確認したディレクトリを指定する。未指定なら発行済みの予測は空になる。

過去検証を加える場合は、[日次予測](forecast-daily.md) と同じ Python 環境と Small の重みを `CHRONOS_PYTHON` と `CHRONOS_MODEL_DIR` で指定する。対象期間と各日の直前 29 日間を含む Fabric v2 を `FABRIC_ROOT` に用意し、下の export 直前に `args+=(--fabric "$FABRIC_ROOT" --backtest-from 2026-12-06 --backtest-to 2026-12-13)` を追加する。開始日と終了日を含む。実行当日以降と発行済みの日付は指定できない。発行版を維持するには、対象の発行版を含む `FORECAST_ROOT` を指定し、配備前に旧 ZIP の発行日時、モデル版、各地点の予測値と照合する。

各日について 2 日前の 23 時台までの 28 日分から 48 時間先まで推論し、末尾 24 時間を使用する。気象・イベント補正は加えない。実測の品質が `ok` の時間のみ使い、有効なゼロは保持する。後日訂正された入力が含まれる場合がある。再計算時刻を記録するため ZIP のハッシュは実行ごとに変わる。日次台帳への書き込みは行わない。

```bash
set -eu
npm run build
npm run build:lambda -- --toyama
npm --prefix infra/cdk run build
mkdir -p .artifacts
work=$(mktemp -d "$PWD/.artifacts/preview.XXXXXXXX")
args=()
if test -n "${FORECAST_ROOT:-}"; then args+=(--forecast-root "$FORECAST_ROOT"); fi
node dist/api/export-toyama.js --output "$work/preview.zip" "${args[@]}"
sha=$(sha256sum "$work/preview.zip" | cut -d' ' -f1)
key="snapshots/toyama-${sha:0:16}/preview.zip"
```

手順 1 でスタックを配備し、同じシェルで `bucket` に公開版の `SnapshotBucketName` を設定してから実行する。

```bash
aws s3api put-object --bucket "$bucket" --key "$key" --body "$work/preview.zip" \
  --content-type application/zip --if-none-match '*' --server-side-encryption AES256
aws s3api get-object --bucket "$bucket" --key "$key" "$work/check" >/dev/null
cmp "$work/preview.zip" "$work/check"
```

同じキーが存在する場合は上書きせず、読み戻しと照合から再開する。

## 旧チーム版の配備と検証記録

以下は撤収済みの環境での記録。費用試算と配備コマンドは当時の構成に限る。

<details>
<summary>旧チーム版の構築、費用、検証、撤収の記録を表示</summary>

[実環境統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14) で配備した東京の独立した `ToyamaPulsePreview` は、[ローカルの富山 27 地点](loop-harness.md#富山-27-地点をローカルで確認する) と同じ集計結果をチーム向けに配信していた。画面は Amplify に手動配備し、API Gateway HTTP API が Cognito の JWT と読み取りスコープを検証する。通常の Lambda が既存の TypeScript ルーターを使い、非公開 S3 の配信用 ZIP 内の Parquet を DuckDB で読む。

2026-12-15 に分析 API の Web Functions 比較を終え、現行構成の継続を決めた。2026-12-20 に[会話 API](conversation.md#会話-api-の配備と切り戻し)だけを Lambda Web Functions に移した。Hono への移行と PR 単位の自動配備は今回の範囲外とする。日次予測は既存の別ジョブで運用する。[比較結果](web-functions.md#東京での比較結果) · [PR #91](https://github.com/nuance-sudo/buri-hackathon/pull/91)

## 過年度の人流

2026-12-15 に [#29 の取得済み履歴](passages-update.md#過年度の取得結果と再現)を追加した。地図上部の表示日で過去の日付を選び、「実測」を確認する。追加時点で 2023-02-25〜2026-12-14 の 1,389 日を収録し、以後は毎朝の更新で日付が増える。通常地図の平日平均・土日祝平均にも過年度を含む。祝日は[内閣府の CSV](https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html)に基づく。

- 過年度の通行人数がない旧形式の 49 地点日は時別の行を作らない。時間枠のある地点のうち、注記のない終日ゼロや機器障害は地図上で未計測として扱う。通常のゼロは保持する。2024 年 4 月の観測時間変更があるため、年をまたぐ比較には 05〜23 時台を推奨する。
- 2025-09-01 以降の市内電車は保存済み GTFS の有効期間内で予定を表示する。2025 年の対象期間は同じ版の平日・土日祝を使い、例外日 5 日の切り替えを確認した。それより前は有効なダイヤがない。過年度の気象・予測は追加していない。
- 分析用の時別表と出典表は、既存の非公開バケットの `analytics/passages/<スナップショット ID>/` に保存した。品質レポートとマニフェストも同じ場所にある。配信用 ZIP には履歴全体の出典と時別表の SHA-256 を付け、地点日ごとの詳細な取得記録は分析用の出典表に残す。地図の API に分析用の読み取り権限は追加していない。

### 既存の固定版から履歴入りの版を再現する

[一度限りの移行処理](../src/api/history-archive.ts)は、旧固定版 `toyama-b84c2dafb0d023ab`、過年度の分析用マニフェストと同じ場所の人流 Parquet、内閣府の祝日 CSV、12 月 15 日の照合時に保存した台帳 ZIP を使う。入力版をハッシュで限定する。最新の台帳は日次更新側で読み取る。機密データと出力を Git に含めない。

```sh
npm run build
node dist/api/history-archive.js base.zip path/to/manifest.json syukujitsu.csv ledger.zip history.zip
```

履歴入り固定版は `toyama-23b40f394c978bc6`。非公開 S3 の `snapshots/<版>/preview.zip` に新規保存し、読み戻して照合する。固定版の参照を API と更新関数の両方で切り替えてから更新関数を起動する。日次配信用 ZIP だけを差し替えると、翌朝に旧固定版から作り直される。

2026-12-15 に 12 月 14 日の実測を反映した。27 地点 × 24 時間のうち有効 624 枠、延べ通過数 95,219。終日ゼロで注記のない 1 地点は 24 枠とも欠測とし、正常なゼロは保持した。12 月 6〜13 日の過去検証、14 日の前日発行版、15 日の Small の予測を同じ ZIP に収録している。

## 費用と運用判断

自動更新に月 0.10 米ドルの予備費を見込む。2 GB の更新関数を 1 日 1 回、各 30 秒と仮定し、S3、スケジュール、ログを含めた運用枠。下記と合わせ月 4.87 米ドル、同じ換算で約 884 円。実行時間や再試行により変動する。

2026-12-14 時点の 30 日分の目安。チームで月 200 回のページ表示、API 1 万回、静的ファイルと API の転送合計 1 GB 以内、ログ 100 MB 以内を想定。Cognito はアカウントの無料枠が使える場合を想定し、その他の無料枠やクレジットは差し引かない。

| 項目 | 米ドル/月 | 計算・配分 |
| --- | ---: | --- |
| 既存予測 | 1.27 | [CPU Lambda](forecast-daily.md#東京への配備と停止) が平均 60 秒で 1 日 6 回、ECR は約 7.4 GB |
| プレビュー | 0.80 | [Cognito Lite](https://aws.amazon.com/cognito/pricing/) の直接ログインは月間アクティブユーザー 1 万人の無料枠内で 0、[HTTP API](https://aws.amazon.com/api-gateway/pricing/) と [Lambda](https://aws.amazon.com/lambda/pricing/)（1 GB × 平均 1.5 秒 × 1 万回）に 0.30、[Amplify](https://aws.amazon.com/amplify/pricing/) の ZIP 配信・通信に 0.50 を配分 |
| 共通 | 1.20 | 既存の予測台帳とプレビューの [S3](https://aws.amazon.com/s3/pricing/)、ログ、定期実行、既存の分類用シークレットなどの予備費 |
| 告知分類・予備 | 1.50 | 外部 API 等の変動費に割り当てる。プレビューからの呼び出しはない |

計 4.77 米ドル。仮に 1 ドル 165 円、税込み換算の余裕を 10% として約 866 円。開発環境の費用は別。CDK から Gen 3 Basic の適用を確認できないため、[東京の Amplify 従量料金](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSAmplify/current/ap-northeast-1/index.json)で 1 GB の配信を 0.15 米ドル、保管を 1 GB 月 0.023 米ドルと見込み、ローカルでビルドする。実行時間や転送量によって変わり、月 1,000 円を保証しない。AWS Budgets の既存通知はアカウント全体用で、この展示の予算超過を検知できない。利用中は API Gateway の Count・5xx、Lambda の Duration、CloudWatch Logs の IncomingBytes と請求明細、外部 API の利用額を確認し、超過見込み時はプレビューを停止する。

## 配備前の確認

次の合成版の deploy は新規環境の初回のみ行う。稼働中の実測版で SHA-256 を省略して deploy すると合成版に戻る。

配備先の AWS アカウントと追加費用の承認、東京の CDK bootstrap を確認する。既存の予測用リソースに権限を追加しない。AWS のプロファイルや接続先を Emulator と共用しない。

```sh
make setup
make setup-emulator
make verify
make verify-emulator
npm run build:lambda
npm --prefix infra/cdk run build
node --test infra/cdk/dist/preview.test.js
npm --prefix infra/cdk run synth -- -c deployMode=preview
aws sts get-caller-identity --region ap-northeast-1
(cd infra/cdk && AWS_REGION=ap-northeast-1 ./node_modules/.bin/cdk deploy -c deployMode=preview ToyamaPulsePreview)
```

## Cognito でのログイン

[CDK](../infra/cdk/preview.ts) が Amplify の手動配備用ブランチと、このプレビュー専用の Cognito ユーザープールを作る。静的な HTML・JavaScript・CSS は公開される。分析用 JSON は含めず、ログイン後に API から取得する。Amplify の Basic 認証と共有コードは廃止した。

1. 管理者はスタック出力 `UserPoolId` のプールにチームのメンバーを 1 人ずつ作成する。ユーザー名と一時パスワードを設定する。自己登録は無効。招待メールを送らない場合、初回パスワードは本人だけが受け取れる手段で渡す。暗号化パラメータで渡した場合はログイン後に初回用パラメータを削除する。
2. `WebOrigin` で「ログインして地図を開く」を選び、Cognito でログインする。初回パスワードは 7 日間有効。初回サインイン時に本人が 12 文字以上の新しいパスワードに変更する。期限切れや紛失時は管理者が一時パスワードを再発行する。
3. 終了時は右上の「ログアウト」を選ぶ。画面は更新トークンの失効を要求し、メモリから認証情報を消して Cognito のセッションを終了する。単に再読み込みした場合は再度ログインボタンを押す。Cognito のセッションが残っていれば再入力は不要。
4. 利用を終えたメンバーはユーザープールで無効化する。署名検証だけでは発行済みのアクセストークンの失効は即時反映されず、有効期限まで最長 10 分は API を利用できる。緊急停止は末尾の手順を使う。

[認可コードと PKCE](https://docs.aws.amazon.com/cognito/latest/developerguide/using-pkce-in-authorization-code.html) を使い、ブラウザにクライアントシークレットを渡さない。リダイレクトをまたぐ認可リクエストの状態は sessionStorage、取得したトークンはメモリに保持する。戻り先はプレビューのルート URL のみ。更新トークンは 1 時間有効。認証情報や認可コードを含む URL はログや Git に残さない。 [ログイン画面](images/aws-preview-access.png)

API Gateway の [JWT オーソライザー](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html) は合成版の GET 全 12 経路と実測版で追加する `/forecast`、`/map-bootstrap` で発行元、署名、有効期限、アプリクライアントと `toyama-preview/read` スコープを検証する。Lambda も認証済みのクレームからアクセストークンの種別、クライアント、スコープを確認し、許可 Origin 以外を拒否する。拒否したリクエストにも料金が発生し得る。ステージで秒間 15・バースト 40 を目安に制限する。実測版 API の S3 権限は専用バケットの固定 ZIP と、自動更新有効時の `daily/preview.zip` の読み取りに限る。合成版は専用バケットの一覧と `snapshots/synthetic-v1/` の読み取りを許可する。ログ保持は 7 日。

## 合成版の初回投入と共通の画面配備

会話地図の試験を行う場合は、[会話スタックの配備](conversation.md#チーム限定プレビュー)を先に行い、ビルド時に `VITE_CONVERSATION_ORIGIN` を設定する。接続先の設定がないと AI による判定は使えない。

CDK で作ったリソースに、合成データとビルド成果物を別々に投入する。CloudFormation の出力で対象を確認する。以下は初回用で、固定版の登録済みオブジェクトを上書きしない。

```bash
set -eu
export AWS_REGION=ap-northeast-1
preview_output() {
  aws cloudformation describe-stacks --stack-name ToyamaPulsePreview \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text
}
bucket=$(preview_output SnapshotBucketName)
api=$(preview_output ApiEndpoint)
test "$(preview_output SnapshotVersion)" = synthetic-v1
test "$api" = "https://$(preview_output ApiId).execute-api.ap-northeast-1.amazonaws.com"
mkdir -p .artifacts
work=$(mktemp -d "$PWD/.artifacts/preview.XXXXXXXX")
npm run fixture:build -- --output "$work/fixture"
npm run snapshot:export -- --source "$work/fixture" --output "$work/export" \
  --version synthetic-v1 --published-at-jst 2026-05-06T09:00:00+09:00 \
  --extensions data/fixtures/synthetic/lakehouse-extensions
prefix=snapshots/synthetic-v1
upload_preview_file() {
  aws s3api put-object --bucket "$bucket" --key "$1" --body "$work/export/$1" \
    --if-none-match '*' --content-type application/json >/dev/null
  aws s3api get-object --bucket "$bucket" --key "$1" "$work/check" >/dev/null
  cmp "$work/export/$1" "$work/check"
}
for file in "$work/export/$prefix"/tables/*.json "$work/export/$prefix"/{parking-reference,tram-network}.json; do
  upload_preview_file "${file#"$work/export/"}"
done
upload_preview_file "$prefix/delivery-manifest.json"
VITE_TEAM_PREVIEW=true VITE_API_ORIGIN="$api" \
  VITE_COGNITO_POOL_ID="$(preview_output UserPoolId)" \
  VITE_COGNITO_CLIENT_ID="$(preview_output ClientId)" \
  VITE_LOGIN_ORIGIN="$(preview_output LoginOrigin)" \
  npm --prefix apps/web run build -- --outDir "$work/web"
(cd "$work/web" && python3 -m zipfile -c "$work/web.zip" index.html assets)
```

Amplify コンソールで出力 `WebAppId` のアプリを選び、全 API 経路に JWT 認証があることを確認した上で `preview` に `web.zip` を[手動配備](https://docs.aws.amazon.com/amplify/hosting/userguide/manual-deploys.html)する。更新時は画面のビルドと ZIP 配備だけを繰り返せる。切り戻しは同じ Cognito 設定の検証済み ZIP を同じブランチに再配備する。旧共有コード版は現在の API に接続できない。今回の配備では同じ手動配備 API を SDK から使用した。API の版は固定しており `current.json` を投入しない。

### Cognito のログイン画面にロゴと配色を適用する

トップページは Amplify の ZIP、パスワード入力画面は [Cognito のホストされた UI（クラシック）](https://docs.aws.amazon.com/ja_jp/cognito/latest/developerguide/hosted-ui-classic-branding.html) で更新する。初回とデザイン変更時に、上の `preview_output` を使って東京のチーム版クライアントを確認し、リポジトリのルートから[横長ロゴ](../apps/web/public/assets/kanburi-header.png)と[専用 CSS](../infra/cognito-login.css) を一緒に設定する。既存の独自設定がある場合は、切り戻し用に元の画像と CSS を保存しておく。

```bash
pool_id=$(preview_output UserPoolId)
client_id=$(preview_output ClientId)
aws cognito-idp get-ui-customization --user-pool-id "$pool_id" --client-id "$client_id"
aws cognito-idp set-ui-customization --user-pool-id "$pool_id" --client-id "$client_id" \
  --image-file fileb://apps/web/public/assets/kanburi-header.png \
  --css file://infra/cognito-login.css
```

新しいプライベートウィンドウでトップからログインに進み、横長ロゴ、青いボタン、認証後の会話地図を確認する。前のデザインに戻すときは、元の画像と CSS を同じクライアントに再設定する。Amplify の ZIP だけを戻しても Cognito の表示は変わらない。

## 実測版への切り替え

当時も[固定 ZIP の作成と照合](#固定-zip-の作成と照合)を行った。次のコマンドは旧チーム版のスタックを配備した記録。

```bash
npm --prefix infra/cdk run synth -- -c deployMode=preview -c toyamaSha256="$sha"
(cd infra/cdk && ./node_modules/.bin/cdk deploy --app cdk.out ToyamaPulsePreview)
```

同じ版が存在する場合は上書きせず、読み戻しと照合から再開する。API を更新後、上記の画面ビルドと Amplify 配備を行う。配備する静的 ZIP は `index.html` と `assets/` のみ。データ ZIP や端末の設定を含めない。

ログイン直後は[会話地図](conversation.md#チーム限定プレビュー)を開き、最新の有効実測日の明細を取得する。前週の比較や電停までの距離は使うときに読み込む。明細の取得範囲は従来どおり、開始日と終了日を指定して全地点で 7 日、1 地点で 180 日まで。地点と時間を両方指定した場合は全期間を参照できる。`/weather-hourly` は 90 日まで。初期画面は計測値がある最新日を選ぶ。発行済みの予測は表示日とデータの種類から選択する。地理院タイルはブラウザから直接読み込み、取得失敗時はグリッドに戻る。[月別取得の API 契約](api-contract.md#地図の人流を月単位で読む)

会話地図は既定で通常日 7 GET。初期取得をまとめる場合は、既存の環境変数を保ったまま Web ビルドに `VITE_MAP_BOOTSTRAP=true` を追加する。先に[一括 API](api-contract.md#会話地図の初期表示)を配備し、通常経路と公開版の当日制限、レスポンスサイズ、表示値を確認する。切り戻しはこの変数を外して再ビルドした画面を配る。認証失敗や通信エラーを別経路に切り替えて再送する処理は入れていない。

API と画面を更新する場合は、先に API を配備し、認証済みの `/health`、月指定の応答、配信版と実測値、明細の期間制限を確認してから画面を配備する。切り戻しは画面を先に戻し、その後に API を戻す。固定 ZIP の切り戻しが必要な場合は前の SHA-256 で再度 synth と deploy を行う。合成版に戻す場合は `npm run build:lambda` を実行し、配備前の手順に従って SHA-256 を省略して配備する。初回投入済みの合成ファイルは再登録しない。

## 実環境での確認

### 月別人流の配備

2026-12-15（日本時間）に東京で分析 API、Amplify の画面の順に配備した。Cognito でログインし、12 月 14 日の全 648 枠と延べ 95,219 通過が従来の日別応答と一致することを確認した。12 月 14 日、12 月 13 日、11 月 18 日、11 月 19 日、12 月 14 日の順に地図を表示すると、人流のリクエストは 11 月と 12 月の各 1 回だった。毎朝 08:40 のスケジュールは有効で、配備時の S3 の内容は維持された。[PR #92](https://github.com/nuance-sudo/buri-hackathon/pull/92)

### 12 月 6〜13 日の過去検証

2026-12-14 に人流実測と 39 電停の予定を 12 月 13 日まで延長した。対象 8 日間は前日発行版がない。会話地図ではこの再計算値を予測に含めない。以下は当時の通常地図でカレンダーの「過去検証」から再計算値と実測を選んだ記録。「実測との照合」を開くと、5〜23 時台に両方がそろった枠で日別の MAE と WAPE を表示する。13 日午後の当日予測はこの照合に含めない。

- 27 地点 × 8 日の原本と照合し、終日ゼロで注記のない地点日は欠測として除外。12 月 14 日の発行済み予測は旧 ZIP の全地点と一致した。追加期間の気象観測は補完していない。
- AWS とローカルの API 応答 28 通りを SHA-256 で照合。Chromium で初期日、各表示モード、8 日分の精度表、6 日と 14 日への移動、事前発行の精度表との分離を確認した。

#### 気象補正前後の比較

人流だけの版を保存したまま、次の手順で比較用の別の ZIP を作る。日次運用のモデルは 12 月 12 日までの正解を含むため、この期間の過去検証には使えない。この比較専用に旧版の `python -m tools.forecast.rain_daily train` を LightGBM が使える環境で実行する。[気象モデルの準備](forecast-daily.md#気象モデルの準備) の 4 入力に `--flow` と `--flow-quality` を加え、期間を `--first 2026-12-06 --last 2026-12-13 --cutoff 2026-12-04` に変えて再学習する。雪の係数は 3 月 31 日までに固定した版を使う。

- `BASE` に初回の過去検証 ZIP、`BLEND` と `SNOW` に上記のモデル、`ANNUAL` に年次予定表 `annual-events.json` のあるディレクトリを指定する。年次補正の該当日があれば処理を止める。発行済みの予測と実測は引き継ぐ。
- `INPUTS` は日付をキーとした JSON。各日に `rain`（[前日初期値の MSM](forecast-rain.md#予報版と入力) の降水量 mm）、`run_utc`（前日 06、03、00 UTC の順で選んだ YYYY-MM-DDTHH:00）を入れる。予報欠測は null、全日欠測の場合は時刻を空文字とする。12 月 5 日も降水履歴として含め、各対象日の 2 日前までを使う。
- 対象日には [雪の処理](../tools/forecast/snow_live.py) と同じ前日 00 UTC の IFS の `forecast_mm_smoothed`、`forecast_snow_cm_smoothed` と富山アメダスの前日 15 時の `previous_depth_cm` を加える。配列はすべて JST 0〜23 時の順で 24 要素。取得時刻と初期値を区別し、元の応答とハッシュ、積雪の観測時刻、地点、品質を別途照合する。
- 予報は後日取得したため、前日の発行時刻までの入手は未確認。12 月 7 日用の積雪深は同地点・同時刻の気象庁観測マップから補った。12 月 8 日の MSM は 3 版とも欠けるため元の予測を保持した。全期間で雪や年次行事による上乗せはなく、それらの効果は評価できない。

```bash
python -m unittest tools.forecast.test_preview_weather
npm run build
node dist/api/replay-weather.js --base "$BASE" --inputs "$INPUTS" \
  --blend "$BLEND" --snow "$SNOW" --annual "$ANNUAL" --output "$work/compared.zip"
```

画面の「実測との照合」は人流のみの予測と、LightGBM を組み合わせた気象補正版を同じ枠で比較する。日別の割合を平均せず、全体の絶対誤差合計を照合枠数（MAE）または実測合計（WAPE）で割る。気象入力だけの効果とは区別する。気象は気象庁と [Open-Meteo](https://open-meteo.com/) 経由の JMA MSM・ECMWF IFS を加工（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）。実測、取得原本とモデルは Git に含めない。

### 初回の実測版

2026-12-14 に東京の同じスタックで実測版に切り替えた。既存の URL とユーザープールを維持した。

- 全 13 経路で認証後 200、未認証 401。別の Origin、ID トークン、無効なトークンを拒否した。検証用ユーザーは削除した。
- ローカルと AWS の 19 通りの API 応答を、転送圧縮を解いてから SHA-256 で照合した。地点、実測、平日・休日の集計、気象、イベント、電車、周辺集計、予測が一致した。
- 人流は 1 月 1 日〜12 月 5 日の 339 日分。全地点欠測が 5 日ある。カメラ 27 地点の名称・参照座標・精度・台数をマスタと照合した。電停は 39 件で主要 4 電停に本数ラベルを表示する。予測は 12 月 14 日の発行版を収録した。予測日の電車は未収録。
- Chromium で航空写真、淡色地図、ベクトル地図、時間帯の変更、地点詳細と 500 m 集計、予測日の選択を確認した。タイル通信だけを遮断した際に 27 地点がグリッドに残り、通信復旧後に航空写真を再選択できることも確認した。

### 切り替え前の合成版

2026-12-14 に東京のスタックを更新した。既存の Amplify URL、API、非公開 S3 の 18 ファイルを維持し、共有コード用のシークレットを撤収した。Chromium で次を確認した。

- 不正な認可コールバックを拒否し、URL からコードを除去。320 px 幅でもログイン画面に横スクロールがない。
- 検証用ユーザーの初回パスワード変更後、PKCE でログイン。全 12 経路で 200 と `x-snapshot-version: synthetic-v1` を確認。未認証は全経路で 401。ID トークン、不正なトークン、許可以外の Origin を拒否。
- 3 地点の表示、5 月 4 日の 10 時台から 11 時台への変更、電停の予定 2 本/時を確認。ログアウト時に更新トークンの失効が 200 になり、再ログインで認証を要求した。検証用ユーザーは削除済み。

![プレビューで合成データを使い、11 時台の人流と電車を比較](images/aws-preview-pulse-tram.png)

## 停止・撤収

緊急時は対象スタックの `ApiFunctionName` の予約済み同時実行数を 0 にし、Amplify の preview ブランチを停止・削除する。通常の撤収では先に `SnapshotBucketName` を控え、対象を再確認して CDK の `destroy -c deployMode=preview ToyamaPulsePreview` を行う。専用ユーザープールの全ユーザーとログも削除される。スタック外で初回用パラメータを作成した場合は別途削除する。保持された専用 S3 バケットは対象の合成版と実測版を確認後、旧版と削除マーカーを含めて空にし、削除する。URL と API の停止を確認する。共有の CDKToolkit、日次予測用スタック・台帳は撤収対象に含めない。合成データでの動作確認には[ローカルの検証手順](loop-harness.md)を利用する。

</details>
