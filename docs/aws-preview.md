# 勘ぶり。一般公開版の配信と運用

[公開サイト](https://preview.d3a2i9bda9s18u.amplifyapp.com/) · [再配備](#自動更新を維持した再配備) · [更新確認と復旧](#更新確認と復旧) · [初回構築](#一般公開版の準備)

2026-12-21 に東京の一般公開版へ一本化した。画面は Amplify に手動配備する。分析 API は `KanburiPublic`、会話 API は `ToyamaPulseEventConversationWeb` の Lambda Web Functions で動く。日次予測は `toyama-daily` が担当する。[構成の判断](adr/0008-aws-hackathon.md) · [ログインと当日のゲスト利用](adr/0009-public-access.md)

ログイン後は[会話地図](conversation.md#地図から始める)を使う。地図右下の「まちの動き」から質問でき、上部の「都市プロファイル」から観測地点の詳細を開ける。ローカル版の通常地図や定型質問のモックへの切り替えはない。

## 毎朝の人流更新

- 毎朝 **08:40（日本時間）** に EventBridge Scheduler が専用の更新 Lambda を起動する設定。08:10 の照合後に前日までの実測と、その時点で発行済みの予測を取り込む。昼の補正や遅れて到着した実測は次回の対象となる。会話地図では開いた時点の配信版を使う。更新後のデータを見るには画面を再読み込みする。[日次処理](forecast-daily.md) · [月別取得の API 契約](api-contract.md#地図の人流を月単位で読む)
- 更新専用ロールが日次バケットの `forecast/state.zip` と配信用の固定 ZIP を読み、[更新処理](../src/api/daily-archive.ts)で 12 月 14 日から前日までを毎回再集計する。遅れて到着したデータも取り込める。展示の対象は 2027-01-09 まで。路面電車は同じ GTFS 版の平日・土日祝の 39 電停の時刻別予定を使い、[例外日](../data/samples/chitetsu-tram-gtfs/calendar_dates.txt)の 12 月 31 日は土日祝ダイヤにする。道路などの静的データは更新対象外。
- [気象の更新](../src/api/daily-weather.ts)は同じ 08:40 の処理で行う。[初期原本](../data/weather/README.md)と前回の配信 ZIP の気象庁 CSV を使い、未取得日から前日までを取得する。観測値は既存の時別テーブルへ反映し、ログの `weatherThrough` が収録最終日を示す。Open-Meteo の当日から 7 日分は `weather/week.json` に分け、`/weather-hourly` の `weatherForecast.hours` に返す。取得または応答検証の失敗時はソースごとに前回分を維持する。人流の予測モデルは変更しない。
- 導入時は更新 Lambda と分析 API を再ビルド・配備し、Web 版も更新する。初回配信後は 2026-01-01 と前日の各 144 行、年末年始を含む予報期間、配信ログを確認する。従来の展示用人流更新の対象上限（2027-01-09）は維持する。
- 元の予測と取得記録のハッシュ、主キー、日付、予測と実測の全時間枠を検査する。予測が発行されていない日は実測のみを扱う。全地点で前日の有効実測がない、評価済みの数値が取得原本と異なる、既存の発行値や有効な観測枠を失うといった場合は更新しない。部分到着では未着の枠をゼロにしない。
- [公開処理](../src/api/refresh.ts)は検証後に非公開の `daily/preview.zip` を ETag 条件付きで置換する。同じ版なら書き込まない。S3 バージョニングで旧版を 7 日間保持する。API は 60 秒ごとに次のリクエストで変更を確認する。ハッシュ不一致や読込失敗時は手元の検証済み版を保持し、初回なら固定 ZIP を使う。API に日次台帳の権限はない。
- 最後の起動予定は 2027-01-12 08:40。終了日時は同日 10:00（UTC 01:00）で、日次予測の撤収前に起動を終える。自動停止後も配布済みの版は読める。スケジュール自体と更新 Lambda はスタックの撤収時に削除する。延長時は予測の運用期限、対象日、祝日と GTFS の適用期間を一緒に見直す。

### 更新確認と復旧

CloudFormation の出力 `RefreshFunctionName` から更新 Lambda を特定する。CloudWatch の Errors と 7 日保持のログで `through`（実測対象日）、`version`、`changed` を確認する。認証済みの `/health` の `x-snapshot-version`、`/pedestrian-dates` の最終日と `/forecast` の実測を照合する。スタック出力 `SnapshotVersion` は固定の復旧版。配信中の版は日々変わる。

異常時は対象スタックの `RefreshSchedule` を無効化し、実行中の更新が終わってから調べる。未着・台帳側のエラーなら次の照合後に更新 Lambda を空の JSON で再実行する。配信を戻す場合は S3 のバージョン履歴から検証済み ZIP を選び、保存済み SHA-256 と照合する。現在の ETag を条件に同じキーへ `sha256` メタデータ付きで保存し、60 秒以上待って版を確認する。復旧後に再有効化する。台帳自体は上書きしない。

### 公開 API の保護

[#196](https://github.com/nuance-sudo/buri-hackathon/issues/196) で 2026-12-31 に切替済み。**通常の再配備でも両公開スタックに同じ `api_distribution_id` を指定する。** 現在の両エンドポイントの AuthType とリソースポリシーを確認し、直結運用中だけ `api_distribution_id=direct`、移行後は `KanburiApiEdge` の出力 `ApiDistributionId` を使う。未指定は合成時に停止する。

公開画面の通常版と評価版の両方で `VITE_API_ORIGIN` と `VITE_CONVERSATION_ORIGIN` に `KanburiApiEdge` の `ApiOrigin` を使う。配信スタックを更新するときは **`-c serveApi=true` を維持する**。下の配信無効の例は新規構築専用。WAF は Count で、IP 別の遮断は行っていない。

初回切替では配信を有効化し、公開状況とプリフライトを確認後、Amplify ジョブ 44 の通常版・評価版の接続先と許可ホストを変更してジョブ 45 で配備した。続いて東京の各スタックではエンドポイントの認証方式と関数ポリシーだけを更新した。未署名の旧 URL は双方で 403。開いたままの画面は再読み込みが必要。

#### 費用と配備前の確認

- STS で東京の公開スタックと同じアカウントか確認する。us-east-1 で `aws freetier get-account-plan-state` と `aws pricing-plan-manager list-subscriptions` を確認する。AWS Free Tier の対象、Free 3件使用済み、全プラン100件使用済み、契約上の対象外や判定不能なら停止する。[Free の制限と対象外](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html)を照合する。空きだけでは加入を保証できない。
- [CDK](../infra/cdk/api-edge.ts) は米国東部に専用 ACL、OAC、配信と [FREE 契約](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-pricingplanmanager-subscription.html)を定義する。配信と ACL が先に作られるため、契約成立前や失敗時に従量料金が発生し得る。新規課金の承認前は synth まで。加入失敗時は残存リソースと請求を確認し、有料プランや従量運用への変更は別途判断する。
- Free の目安は月100万リクエスト、100 GB、ビヘイビア5、WAF 5ルール。上限超過で即停止しない。利用量通知（50/80/100%）と配信の 4xx・5xx、WAF の CountedRequests・BlockedRequests、関数の実行数・429、会話の日次残枠を監視する。Lambda、Decisions、ログ保存などは別料金。JWT や本文の記録を避けるため WAF のサンプリングは無効にする。

#### 切替と検証

1. 検証環境で東京の出力 `ApiEndpoint` と `ConversationOrigin` をそれぞれ下の変数に設定する。元の画面 ZIP と各スタックの設定を保存する。us-east-1 の CDK 実行環境を確認し、以下を合成して差分を確認する。初回は配信無効、Count のみ。配備する場合は合成したディレクトリを指定して `cdk deploy --app cdk.out KanburiApiEdge` を実行する。

   ```bash
   npm --prefix infra/cdk run build
   npm --prefix infra/cdk run synth -- --app 'node dist/api-edge.js' \
     -c analyticsOrigin="${analytics_origin:?}" -c conversationOrigin="${conversation_origin:?}"
   ```

2. 契約が ACTIVE で配信と ACL の両 ARN を含むことを確認する。配信 ID を指定し、下の自動更新手順と一般公開版の手順 3 で東京の両スタックを更新する。毎回 diff で固定 SHA、dailyBucket、会話の既存設定、両方の IamAuth と配信限定のポリシーを照合する。既存の別の関数ポリシーがある場合は上書きしない。[OAC の署名](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-lambda-web.html)は JWT を保持する。未署名の旧 URL は許可 Origin と有効な JWT を付けても 403 になり、関数の実行数が増えないことを両系で確認する。
3. 同じ edge 合成に `-c serveApi=true` を追加して配備し、Deployed を待つ。以後の更新でもこの指定と設定済みの WAF 引数を維持する。Host を除くヘッダーとクエリを転送する。管理ポリシー CachingDisabled と AllViewerExceptHostHeader を使い、エラーの TTL も0秒にする。両 API の no-store を維持し、同じ要求を繰り返しても Hit せず、別利用者に応答が再利用されないことを確認する。
4. [AWS の一般手順](https://repost.aws/knowledge-center/cloudfront-authorization-header)ではキャッシュ無効時にこの組合せで Authorization を転送できる。一方、[Web Functions 専用手順](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-lambda-web.html)は GET と HEAD でキャッシュポリシーに Authorization を含めるよう求める。認証済み GET /health が成功するまで本番には進まない。下表を検証し、本番は保守時間に同じ順で切り替える。旧タブは手順 2 から API を利用できない。「一般公開版の準備」の手順 4 で画面をビルドする前に `VITE_API_ORIGIN` と `VITE_CONVERSATION_ORIGIN` を共に出力 `ApiOrigin` に設定して Amplify に配備し、再読み込みを案内する。ログイン先と許可 Origin は Amplify のまま。

| 確認 | 期待する結果 |
| --- | --- |
| 正常な JWT と許可 Origin | GET /health、クエリ付き分析、gzip の /map-bootstrap、POST /conversation と /test-log の合成 JSON が成功。記録と会話の処理が混ざらない |
| 欠落・無効 JWT、許可外 Origin | 通常経路で前者は401、後者は403。OPTIONS は許可 Origin と正しいメソッド・ヘッダーで204 |
| ゲスト | /event/status は常に200。期間内は /event/map-bootstrap と /event/conversation が成功。期間外は順に401、410。期間の両側は固定時刻のテストも使い、本番の開催設定は変えない |

#### Count から Block への移行と復旧

全体は1 IP あたり5分6000件を仮置きした。共有 Wi-Fi で100台が毎分12件送る想定で、実測値ではない。2026-12-31 に us-east-1 で WAF CheckCapacity は共通ルールだけで2 WCU、通常・ゲストの会話パスを URI 完全一致でまとめる追加ルール込みで8 WCU だった。後者の ACL は Free 加入時に対象外と判定された。共通ルールだけに戻すと拒否対象は配信のみになった。Free では会話専用ルールを使わず、会話の関数上限と日次枠を維持する。

同じ NAT で通常操作と集中時を再現し、端末側の5分間の総送信数（OPTIONS 込み）と CountedRequests を比較する。Count は閾値超過分だけを示す。正規利用のピークに余裕を持たせて `-c allApiLimit=値` を調整し、再試験で誤検知がなければ `-c allApiBlock=true` を適用する。誤遮断時は該当フラグを false に戻す。

配信障害時はまず直前の正常な配信設定を復元する。未署名の直結を再開する必要がある場合はリスクを確認し、両スタックを `direct` で復旧してから直結版の画面 ZIP を戻す。新しい画面を再読み込みし両 API を確認後、配信を無効化する。契約削除は月末解約になり得るため、ロールバックで ACL を外したりスタックを削除したりしない。

### 自動更新を維持した再配備

東京の `KanburiPublic` で、過年度と 2026-12-19 までの実測を含む確認済み ZIP を固定版に指定する。下記の `sha` は固定版の `TOYAMA_SHA256`、`daily_bucket` は同じアカウントの `toyama-daily` の出力 `Bucket`。初期化時のみ固定 ZIP と同じ内容を `daily/preview.zip` に `If-None-Match: *`、メタデータ `sha256`、SHA-256 チェックサム付きで置き、読み戻して検証する。既存の自動更新版を初期化し直さない。

```bash
npm run build
npm run build:lambda -- --toyama
npm run map:web
npm --prefix infra/cdk run build
node --test infra/cdk/dist/preview.test.js
npm --prefix infra/cdk run synth -- -c apiDistributionId="${api_distribution_id:?}" -c deployMode=public \
  -c toyamaSha256="${sha:?}" -c dailyBucket="${daily_bucket:?}" -c eventAreas=true
(cd infra/cdk && ./node_modules/.bin/cdk deploy --app cdk.out KanburiPublic)
```

公開版の `ApiEndpoint` は東京の分析用 Web Function、`MapRevision` はそのリビジョン。直結時だけ、画面の `VITE_API_ORIGIN` にこのエンドポイントを使う。CloudFront 利用時は[共通の接続先](#公開-api-の保護)を使う。配備後は許可 Origin からの OPTIONS とログイン後の一括応答、未認証と開催期間外ゲストの拒否を確認する。

- `npm run map:web` は lockfile に従って Linux Arm64 用 DuckDB を一時ディレクトリに用意し、[HTTP サーバー](../src/api/map-web.ts)を含む配備用コードを生成する。更新関数は Linux x64 のまま。
- 直結時の認証方式は ApplicationManaged。関数で Origin と Cognito の署名・発行元・クライアント・トークン種別・スコープを確認する。[ゲスト制限](adr/0009-public-access.md)はサーバー時刻で判定する。認証に失敗する要求でも実行費が発生しうる。最大 2 環境、各 4 件同時、エンドポイント上限は毎秒 100 件。緊急停止は分析用 Web Function のエンドポイントの上限を 0 にする。
- [配信版ごとのキャッシュ](../src/api/map-cache.ts)は、gzip 対応の `GET /map-bootstrap` でクエリなしの成功応答を再利用する。ブラウザーには no-store を返す。各環境では 60 秒ごとに次の要求で日次 ZIP を確認し、新しい版を開けたら交換する。処理中の旧版は最後の読み取りが終わってから閉じる。日次版の読込に失敗した場合は検証済みの版を維持し、初回に限り固定版を読み込む。

`dailyBucket` を省いた再配備ではスケジュールと更新関数を撤収し、API を固定版に戻す。旧環境の配備手順や初回用の手順を稼働中の自動更新環境にそのまま適用しない。

### 画面だけを更新する

CloudFront 切替後は手順 3 と 4 の API 接続先を両方とも `ApiOrigin` に読み替える。公開版のスタック出力を使い、[一般公開版の準備](#一般公開版の準備)の手順 2 と 3 で環境変数を設定する。既存の会話 API を使うときは手順 3 の `ConversationOrigin` の取得だけでよい。手順 4 と 5 で画面を配備し、通常日の初回と再訪で分析用の `GET /map-bootstrap` が各 1 回になることを確認する。認証、公開期間の確認、静的ファイルは別に数える。

### 公開するイベントの更新

`KanburiPublic` の出力 `SnapshotBucketName` を `snapshot_bucket` に設定し、[受付スタック](../apps/event-mcp/README.md)を `-c eventAreas=true -c eventOutputBucket="${snapshot_bucket:?}"` で配備する。原本の保存先は引き続き `CandidateBucket`。公開版の分析 API は `-c eventAreas=true` で自身の配信用バケットを参照する。チーム用プレビューだけは `-c eventBucket` に表示用 JSON を置いたバケットを明示する。画面の `VITE_EVENT_AREAS=true` を維持する。

ログイン時の `GET /event-areas` と開催期間中の `GET /event/event-areas` は、収集ごとに更新する非公開の `events/derived/map-events.json` を返す。初回と15分ごとに取得する。

初回配備時は過去の保存通知が届かない。集計関数 `MapEvents` に実在の通常原本を指定した S3 通知形式の JSON（`Records[0].s3.bucket.name` と `Records[0].s3.object.key`）を1回渡し、配信用バケットで出力の行数と更新日時を確認する。再集計で原本を再投稿しない。地図 API の失敗時は初回だけ静的版を使い、取得成功後は前の表示を維持する。静的版に切り戻すときは画面の `VITE_EVENT_AREAS` を外す。

保存先を移すときは集計側を先に切り替え、同じ原本に対して移行前後の JSON の SHA-256 が一致することを確認する。地図 API に移行先の JSON の読取権限を追加し、参照先の変更と動作確認後に旧権限を外す。新着があれば再集計し、原本の最終更新より新しいことを確かめる。切り戻しには移行前の JSON と旧設定を使う。

画面配備時には前回の静的版を引き継ぐ。匿名で読める静的版を別途更新する場合だけ、画面ビルド後、ZIP 作成前に以下を実行する。リポジトリのルートで `npm run build` を済ませ、公開する日程・会場・出典を確認した受付 JSON（v2）だけを指定する。原本は配信ディレクトリと Git に置かない。

```sh
node dist/events/public-feed.js /private/grok-web.json /private/grok-x.json
```

生成先は `apps/web/dist/assets/map-events.json`。イベントを更新しない場合は前回確認した同ファイルを同じ場所に入れる。配備後は [公開 JSON](https://preview.d3a2i9bda9s18u.amplifyapp.com/assets/map-events.json) と生成物を照合し、カレンダーと会場の概要を確認する。地図は初回と15分ごとに取得し、通信に失敗すると直前の表示を維持する。[公開範囲と更新方針](adr/0010-event-intake.md#公開版のイベント表示)

## 一般公開版の準備

[公開期間と利用上限](adr/0009-public-access.md)に従う。以下は独立した公開版用。新規リソースと継続費用の承認、実測データの加工・公開条件と掲載範囲の確認を済ませてから配備する。

1. 以下は初回構築専用。稼働中は [自動更新を維持した再配備](#自動更新を維持した再配備) を使う。公開可能な固定 ZIP を[固定 ZIP の作成と照合](#固定-zip-の作成と照合)でローカルに作成する。東京で `npm run build`、`npm run build:lambda -- --toyama`、`npm run map:web` と `npm --prefix infra/cdk run build` を済ませ、`npm --prefix infra/cdk run synth -- -c apiDistributionId="${api_distribution_id:?}" -c deployMode=public -c toyamaSha256="$sha"` を実行する。`KanburiPublic` を配備し、このスタックの `SnapshotBucketName` のみに固定 ZIP を同じキーで登録・照合する。固定 ZIP の照合後に日次 ZIP を初期化し、[再配備手順](#自動更新を維持した再配備)で `dailyBucket` を指定して更新関数を配備する。初回は手動で起動し、[更新結果を確認](#更新確認と復旧)する。通常経路の JWT と当日専用 GET の一覧を確認する。
2. `KanburiPublic` の出力 `WebOrigin`、`UserPoolId`、`ClientId` を順に `WEB_ORIGIN`、`VITE_COGNITO_POOL_ID`、`VITE_COGNITO_CLIENT_ID` に設定する。公開版は CDK で Essentials のマネージドログインにロゴと配色を設定する。従来の CSS 適用手順は不要。配信後はトップページから認可リクエストに `lang=ja` が付き、ログイン・新規登録・パスワード再設定が日本語で表示されることを確認する。
3. [会話 API](conversation.md#公開版の会話-api)の承認済み `OPENAI_SECRET_ARN` を使う。`TRIAL_TABLE` と `TRIAL_END_MS` を解除し、`PUBLIC_EVENT=burikaigi2027` を設定して `npm run conversation:web` と `(cd infra/cdk && ./node_modules/.bin/cdk synth --app 'node dist/conversation-web.js' -c apiDistributionId="${api_distribution_id:?}" ToyamaPulseEventConversationWeb)` を実行する。このスタックを配備し、`ConversationOrigin` を `VITE_CONVERSATION_ORIGIN` に設定する。日次用と当日用のカウンターを新設する。緊急停止時はこの Web Function のリクエスト上限を 0 にする。
   [入力支援 C の追加分析](../tools/conversation-eval/assist-b/answerability.md#aws-で追加分析を試す)は休止中。Decisions の回答可否判定には従来どおり `VITE_ASSIST_ANSWERABILITY=true` を使う。追加分析を再開するときだけ、会話 API で `ASSIST_RESPONSES_ENABLED=true` と `ASSIST_RESPONSES_MODEL=gpt-6-luna`、Web で `VITE_ASSIST_RESPONSES_ENABLED=true` を追加する。Decisions と Responses を利用できる同じキーを使う。
4. [音声入力](conversation.md#音声で入力する)は公開版のビルドで chibi-runtime の固定カタログから日本語 chibi-asr-v2 INT8 を取得し、サイズと SHA-256 を確認する。Amplify の ZIP には既定の `assets/chibi-asr-v2/`、または [初代に切り戻す場合](conversation.md#音声モデルの比較と切り戻し)の `assets/chibi-asr/` の一方だけを含める。モデル、JS、WASM、LICENSE、NOTICE.txt を確認する。配信後はマイクの初回起動時に同じオリジンから取得できること、地図タイル、ログインからの復帰を確認する。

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
