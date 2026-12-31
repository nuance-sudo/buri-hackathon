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

東京の `KanburiPublic` で、過年度と 2026-12-19 までの実測を含む確認済み ZIP を固定版に指定する。下記の `event_bucket` は `KanburiEventMcp` の出力 `CandidateBucket`、`sha` は固定版の `TOYAMA_SHA256`、`daily_bucket` は同じアカウントの `toyama-daily` の出力 `Bucket`。初期化時のみ固定 ZIP と同じ内容を `daily/preview.zip` に `If-None-Match: *`、メタデータ `sha256`、SHA-256 チェックサム付きで置き、読み戻して検証する。既存の自動更新版を初期化し直さない。

```bash
npm run build
npm run build:lambda -- --toyama
npm run map:web
npm --prefix infra/cdk run build
node --test infra/cdk/dist/preview.test.js
npm --prefix infra/cdk run synth -- -c deployMode=public \
  -c toyamaSha256="${sha:?}" -c dailyBucket="${daily_bucket:?}" -c eventBucket="${event_bucket:?}"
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

[受付スタック](../apps/event-mcp/README.md)を `-c eventAreas=true` で配備する。公開版は上記の `eventBucket` と画面の `VITE_EVENT_AREAS=true` を維持する。ログイン時の `GET /event-areas` と開催期間中の `GET /event/event-areas` は、収集ごとに更新する非公開の `events/derived/map-events.json` を返す。初回と15分ごとに取得する。

初回配備時は過去の保存通知が届かない。集計関数 `MapEvents` に実在の通常原本を指定した S3 通知形式の JSON（`Records[0].s3.bucket.name` と `Records[0].s3.object.key`）を1回渡し、出力の行数と更新日時を確認する。再集計で原本を再投稿しない。地図 API の失敗時は初回だけ静的版を使い、取得成功後は前の表示を維持する。静的版に切り戻すときは画面の `VITE_EVENT_AREAS` を外す。

画面配備時には前回の静的版を引き継ぐ。匿名で読める静的版を別途更新する場合だけ、画面ビルド後、ZIP 作成前に以下を実行する。リポジトリのルートで `npm run build` を済ませ、公開する日程・会場・出典を確認した受付 JSON（v2）だけを指定する。原本は配信ディレクトリと Git に置かない。

```sh
node dist/events/public-feed.js /private/grok-web.json /private/grok-x.json
```

生成先は `apps/web/dist/assets/map-events.json`。イベントを更新しない場合は前回確認した同ファイルを同じ場所に入れる。配備後は [公開 JSON](https://preview.d3a2i9bda9s18u.amplifyapp.com/assets/map-events.json) と生成物を照合し、カレンダーと会場の概要を確認する。地図は初回と15分ごとに取得し、通信に失敗すると直前の表示を維持する。[公開範囲と更新方針](adr/0010-event-intake.md#公開版のイベント表示)

## 一般公開版の準備

[公開期間と利用上限](adr/0009-public-access.md)に従う。以下は独立した公開版用。新規リソースと継続費用の承認、実測データの加工・公開条件と掲載範囲の確認を済ませてから配備する。

1. 以下は初回構築専用。稼働中は [自動更新を維持した再配備](#自動更新を維持した再配備) を使う。公開可能な固定 ZIP を[固定 ZIP の作成と照合](#固定-zip-の作成と照合)でローカルに作成する。東京で `npm run build`、`npm run build:lambda -- --toyama`、`npm run map:web` と `npm --prefix infra/cdk run build` を済ませ、`npm --prefix infra/cdk run synth -- -c deployMode=public -c toyamaSha256="$sha"` を実行する。`KanburiPublic` を配備し、このスタックの `SnapshotBucketName` のみに固定 ZIP を同じキーで登録・照合する。固定 ZIP の照合後に日次 ZIP を初期化し、[再配備手順](#自動更新を維持した再配備)で `dailyBucket` を指定して更新関数を配備する。初回は手動で起動し、[更新結果を確認](#更新確認と復旧)する。通常経路の JWT と当日専用 GET の一覧を確認する。
2. `KanburiPublic` の出力 `WebOrigin`、`UserPoolId`、`ClientId` を順に `WEB_ORIGIN`、`VITE_COGNITO_POOL_ID`、`VITE_COGNITO_CLIENT_ID` に設定する。公開版は CDK で Essentials のマネージドログインにロゴと配色を設定する。従来の CSS 適用手順は不要。配信後はトップページから認可リクエストに `lang=ja` が付き、ログイン・新規登録・パスワード再設定が日本語で表示されることを確認する。
3. [会話 API](conversation.md#公開版の会話-api)の承認済み `OPENAI_SECRET_ARN` を使う。`TRIAL_TABLE` と `TRIAL_END_MS` を解除し、`PUBLIC_EVENT=burikaigi2027` を設定して `npm run conversation:web` と `(cd infra/cdk && ./node_modules/.bin/cdk synth --app 'node dist/conversation-web.js' ToyamaPulseEventConversationWeb)` を実行する。このスタックを配備し、`ConversationOrigin` を `VITE_CONVERSATION_ORIGIN` に設定する。日次用と当日用のカウンターを新設する。緊急停止時はこの Web Function のリクエスト上限を 0 にする。
   [入力支援 C の追加分析](../tools/conversation-eval/assist-b/answerability.md#aws-で追加分析を試す)は休止中。Decisions の回答可否判定には従来どおり `VITE_ASSIST_ANSWERABILITY=true` を使う。追加分析を再開するときだけ、会話 API で `ASSIST_RESPONSES_ENABLED=true` と `ASSIST_RESPONSES_MODEL=gpt-6-luna`、Web で `VITE_ASSIST_RESPONSES_ENABLED=true` を追加する。Decisions と Responses を利用できる同じキーを使う。
4. [音声入力](conversation.md#音声で入力する)の初回配備では、先に `KanburiPublic` の Amplify カスタムヘッダーを更新する。Web の ZIP だけではクロスオリジン分離が有効にならない。公開版のビルドは Python 3 で Moonshine の GitHub リリース v0.1.6 と日本語 Tiny を取得し、SHA-256 を照合して `assets/` に同梱する。配信後は `window.crossOriginIsolated` が true であること、マイク、地図タイル、ログインからの復帰を確認する。

   `KanburiPublic` の `ApiEndpoint` と `LoginOrigin` を `VITE_API_ORIGIN` と `VITE_LOGIN_ORIGIN` に設定し、上の `VITE_*` をエクスポートしたシェルで `VITE_PUBLIC_SITE=true VITE_EVENT_AREAS=true VITE_MAP_BOOTSTRAP=true VITE_DIRECT_SPANS=true VITE_CONVERSATION_TRACE=true npm --prefix apps/web run build` を実行する。[イベントを更新](#公開するイベントの更新)し、`apps/web/dist` の `index.html` と `assets/` を ZIP にし、同スタックの `WebAppId` の `preview` ブランチに手動配備する。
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

## 過年度の人流

[#29 で取得した人流履歴](passages-update.md#過年度の取得結果と再現)を地図で確認する。地図上部の表示日で過去の日付を選び、「実測」を確認する。追加時点で 2023-02-25〜2026-12-14 の 1,389 日を収録し、以後は毎朝の更新で日付が増える。通常地図の平日平均・土日祝平均にも過年度を含む。祝日は[内閣府の CSV](https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html)に基づく。

- 過年度の通行人数がない旧形式の 49 地点日は時別の行を作らない。時間枠のある地点のうち、注記のない終日ゼロや機器障害は地図上で未計測として扱う。通常のゼロは保持する。2024 年 4 月の観測時間変更があるため、年をまたぐ比較には 05〜23 時台を推奨する。
- 2025-09-01 以降の市内電車は保存済み GTFS の有効期間内で予定を表示する。2025 年の対象期間は同じ版の平日・土日祝を使い、例外日 5 日の切り替えを確認した。それより前は有効なダイヤがない。過年度の気象・予測は追加していない。
- 分析用の時別表と出典表は、既存の非公開バケットの `analytics/passages/<スナップショット ID>/` に保存した。品質レポートとマニフェストも同じ場所にある。配信用 ZIP には履歴全体の出典と時別表の SHA-256 を付け、地点日ごとの詳細な取得記録は分析用の出典表に残す。地図の API に分析用の読み取り権限は追加していない。
