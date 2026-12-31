---
type: operations-guide
title: AWS 配備と運用ガードレール
description: 東京の一般公開版と独立スタックの境界、通常日とイベント当日の認証・会話枠、日次 ZIP の更新と復旧を示す。
tags: [aws, cdk, security, operations, cognito, deployment]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-31T01:09:35.706Z
sources:
  - id: openwiki-source-01ca1244cf4e0690642609db
    resource: repo://docs/adr/0009-public-access.md
  - id: openwiki-source-ee712802970cba4b94a244d6
    resource: repo://docs/adr/0010-event-intake.md
  - id: openwiki-source-33bced92c7fb3245a55ed953
    resource: repo://docs/aws-preview.md
  - id: openwiki-source-73b4b0feb32c6963eb40ed23
    resource: repo://docs/conversation.md
  - id: openwiki-source-9c5cd2de04cc974251171867
    resource: repo://infra/cdk/analytics-daily.ts
  - id: openwiki-source-e0698ba09ee9f976e40b0718
    resource: repo://infra/cdk/analytics.ts
  - id: openwiki-source-10f9da325413d5be6a3f6537
    resource: repo://infra/cdk/app.ts
  - id: openwiki-source-e69c09c7c573ad1589f5916a
    resource: repo://infra/cdk/conversation-web.test.ts
  - id: openwiki-source-9095b5866aa980f875019c6e
    resource: repo://infra/cdk/conversation-web.ts
  - id: openwiki-source-481dff72e0e4599f25fa7388
    resource: repo://infra/cdk/conversation.ts
  - id: openwiki-source-b0068dd1928baea3283ed98e
    resource: repo://infra/cdk/event-mcp.test.ts
  - id: openwiki-source-4078867a781ef8968c5a6e1d
    resource: repo://infra/cdk/event-mcp.ts
  - id: openwiki-source-23fa351a806eb07e035f6192
    resource: repo://infra/cdk/preview.test.ts
  - id: openwiki-source-c3bab869af344a20c2d865db
    resource: repo://infra/cdk/preview.ts
  - id: openwiki-source-03c1c947edc5b626ac66dede
    resource: repo://infra/cdk/toyama-pulse-api-stack.ts
  - id: openwiki-source-5bb827d8c67c0c7e8da39f73
    resource: repo://src/api/event-access.ts
  - id: openwiki-source-102875c3226fae6d9ad48b56
    resource: repo://src/api/map-web.ts
  - id: openwiki-source-65e1676c164a4235ca8cbb2e
    resource: repo://src/api/preview-auth.ts
  - id: openwiki-source-2d7c5fb169c049fd70f04072
    resource: repo://src/conversation/lambda.ts
  - id: openwiki-source-5349f663d06b767fdefd35e9
    resource: repo://src/conversation/test-log-store.ts
generated: { by: "openwiki/0.11.0", at: "2026-12-31T01:09:35.706Z" }
---

# AWS 配備と運用ガードレール

一般公開は東京（`ap-northeast-1`）に一本化している。画面は `KanburiPublic` の Amplify `preview` ブランチに手動配備し、分析 API は同スタック、会話 API は独立した `ToyamaPulseEventConversationWeb` の Lambda Web Function で動く。`preview` というブランチ名はチーム版の稼働を意味しない。新規リソースと継続費用は事前承認を取り、公開データの利用条件と掲載範囲を確認する。認証情報をリポジトリ、配信物、ログ、この Wiki に保存・掲載しない。[公開版の配備手順](../../docs/aws-preview.md)・[システム概要](../architecture/system-overview.md)

## 公開と検証の構成

| `deployMode` | CDK の構成 |
| --- | --- |
| `aws`（既定） | 通常の API スタック。preview 用の Cognito／Amplify は作らず、必要な許可 Origin は `allowedOrigin` で指定する。 |
| `emulator` | `us-east-1` の `BootstraplessSynthesizer`。Lambda コードは `CodeBucket`／`CodeKey` で参照する。 |
| `preview` | 東京の認証付き検証構成。合成スナップショット `synthetic-v1` を使える。撤収済みチーム版の再配備手順ではない。 |
| `public` | 東京の `KanburiPublic`。内部では `preview` と `publicSite` がともに有効。分析 API は API Gateway ではなく ApplicationManaged の Web Function。 |

固定 ZIP の `toyamaSha256` は非エミュレータの preview 系構成でだけ使える、小文字 16 進 64 桁の値。`public` では必須であり、`dailyBucket` を指定する場合もこの値と有効な S3 バケット名が必要。`eventBucket` は固定 ZIP 付きの認証済み `preview` 専用で、`public` には指定できない。[CDK エントリー](../../infra/cdk/app.ts)・[API スタック](../../infra/cdk/toyama-pulse-api-stack.ts)

## 認証とイベントの時間窓

公開版の Cognito は Essentials とマネージドログイン v2。メール確認付き自己登録、メールでのパスワード復旧、CDK 管理のロゴと配色を使う。認可リクエストに `lang=ja` を付け、外部 IdP は使わない。公開用プールはスタック削除後も保持する。検証 `preview` は Lite と旧 Hosted UI、管理者作成のユーザーのみ。共通のブラウザークライアントはクライアントシークレットなしの authorization code grant、`toyama-preview/read` スコープ、アクセストークンと ID トークンは 10 分、リフレッシュトークンは 1 時間。

検証 `preview` の HTTP API では API Gateway が JWT とスコープを検証し、Lambda は許可 Origin、`token_use=access`、クライアント ID、スコープも確認する。公開版の分析・会話は ApplicationManaged で、関数側で許可 Origin と Cognito アクセストークンを検証する。アプリ内のクレーム検査や Origin だけでは署名検証の代わりにならない。公開の分析と会話は各最大 2 環境、環境あたり同時 4 件、毎秒 100 件。タイムアウトは分析 30 秒、会話 19 秒。過去の [IAM 署名による比較](../../docs/web-functions.md) は合成データでの試験であり、公開版の設定ではない。

トップは `GET /event/status` で入口を選ぶ。ゲスト用の地図 GET と `POST /event/conversation` は `PUBLIC_EVENT=burikaigi2027` かつサーバー時刻が **2027-01-09 00:00 JST 以上、2027-01-10 00:00 JST 未満**の場合だけ利用できる。通常経路は当日も JWT が必要。期間外の新しいゲスト取得・質問は拒否される（有効な Origin で期間外の場合、地図 GET は `401`、会話は `410`）。会話は当日テーブルがなければ `410`、Origin 不一致は `403`。受信済みのデータは回収できない。[公開範囲の ADR](../../docs/adr/0009-public-access.md)

```mermaid
flowchart TD
  subgraph Public["KanburiPublic"]
    Web["Amplify の公開画面"]
    Login["Cognito マネージドログイン"]
    Map["分析 Web Function"]
    Zip["非公開の固定 ZIP と日次 ZIP"]
    Web --> Login
    Map --> Zip
  end
  subgraph Conversation["ToyamaPulseEventConversationWeb"]
    Chat["会話 Web Function"]
    Daily["通常日カウンター"]
    Event["当日共通カウンター"]
    Chat --> Daily
    Chat --> Event
  end
  Web -->|通常 GET は JWT| Map
  Web -->|通常 POST は JWT| Chat
  Web -->|当日専用 GET はサーバー時刻で判定| Map
  Web -->|当日専用 POST はサーバー時刻で判定| Chat
```

公開版では分析と会話の関数がそれぞれ認証・期間を判定し、当日のログイン済み会話も当日共通カウンターを使う。`GET /event/status` は地図データを返さず、開場状態を知らせる。

## 会話の利用枠と最小権限

公開会話は配備時に `TRIAL_TABLE` と `TRIAL_END_MS` を外し、`PUBLIC_EVENT=burikaigi2027` を指定する。従量課金の通常日テーブル（`expiresAt` TTL あり）と当日テーブル（TTL 設定なし）を新設し、非公開試行のテーブルを共有しない。どちらもスタック削除時は削除される。実行ロールは指定の東京のシークレットからの `GetSecretValue`、各カウンターへの `UpdateItem`、日次テーブルの `ConditionCheckItem`、`jp.amazon.nova-2-lite-v1:0` の指定 inference profile と東京・大阪の対応モデルへの `bedrock:InvokeModel` に絞る。関数にはシークレット値ではなく ARN を渡す。

| | 通常日 | イベント当日 |
| --- | --- | --- |
| 送信枠 | JST 午前 0 時で区切り、認証済み `sub` のハッシュごとに 30 回。DynamoDB で個人枠と全体枠を同時に予約する。直接選択で 2 回目の Decisions を使う場合は全体枠だけ追加予約する。 | ログイン済み・ゲストとも当日の全体枠だけを事前予約する。入力中の AI 候補も全体枠を使う。 |
| 全体枠 | 1 日 Decisions 1,000、Bedrock 200。予約後の失敗・中断でも枠は戻らない。 | 当日の全員合計で Decisions 1,000、Bedrock 200。 |
| 枠切れ | 個人枠は `429` と `DAILY_USER_LIMIT`、全体枠は `410`。 | 全体枠は `410`。どちらの日も会話枠切れだけでは地図を止めない。 |

管理者は日次テーブルの `quota-exempt#<sub の SHA-256>` に真偽値の `enabled=true` を設定して個人枠だけを免除できる。免除中も回数を数え、削除または `false` で解除する。識別子やハッシュをリポジトリに残さない。

- **通常日の機能フラグ:** 入力中の AI 候補は停止する。Decisions の回答可否判定は `VITE_ASSIST_ANSWERABILITY=true`。休止中の追加分析を再開する場合だけ、API に `ASSIST_RESPONSES_ENABLED=true` と `ASSIST_RESPONSES_MODEL=gpt-6-luna`、画面に `VITE_ASSIST_RESPONSES_ENABLED=true` を設定する。必要時だけ Responses を追加で呼び、個人枠は二重に消費しない。全員合計 100 回/日の別枠で、枠切れ時は判定結果に `generation.error = "limit"` を付ける。当日は追加分析を呼ばない。
- **非公開試行のみ:** `STRANDS_ANALYSIS=fixed` は公開スタックでは指定できない。検証用の会話 HTTP API は `POST /conversation` を Cognito JWT と同じスコープで保護し、CORS を検証 Origin の POST に制限する（burst 6、rate 3）。従来の Lambda は 19 秒・512 MB。検証用 Web Function のみへの移行では既存試行テーブルを使い、非公開試行は配備時に東京の指定シークレット、Amplify の検証 Origin、Cognito pool/client と将来 24 時間以内の試行期限を検査する。開始後の期限は配備変更で延長できず、試行全体の上限は Decisions 1,000、Bedrock 200。
- **テスト記録:** `POST /test-log` は通常日の認証済み利用だけを受け付け、当日はログイン済みでも拒否する。対応する会話 API を先に配備し、画面を `VITE_CONVERSATION_TRACE=true` でビルドする。記録は既存の日次テーブルに開始から 7 日の TTL で置き、開始枠はモデル枠とは別に JST 日単位で 1 人 10 回、全体 100 回。記録を閲覧できるのは権限のある開発者に限り、実ログを Git や PR に貼らない。停止は `false` で画面を再配備し、開いたままの画面からの受け付けも止めるなら API を対応前の版に戻す。

[会話リクエスト](../workflows/conversation-request.md)・[会話 Web Function の設定](../../infra/cdk/conversation-web.ts)

## 日次 ZIP の更新と復旧

`toyama-daily` の予測処理と公開用の更新 Lambda は別である。更新 Lambda は非公開台帳の `forecast/state.zip` と承認済みの固定 ZIP を読み、12 月 14 日以降の配信データを再集計・検証する。書き込めるのは配信バケットの `daily/preview.zip` だけで、条件付き置換を使い同一版は書き込まない。公開分析 API の権限は固定 `snapshots/toyama-<SHA-256 の先頭16桁>/preview.zip` と、設定時の `daily/preview.zip` の読み取りだけ。取得原本、非公開台帳、秘密情報は配信しない。

Scheduler は毎日 08:40 JST、リトライ最大 1 回。設定上の最終起動は 2027-01-12 08:40 JST、終了は同日 10:00 JST で、その後も配布済みの版は読める。S3 の旧版は 7 日間保持する。API は 60 秒ごとに次の要求で日次版を確認し、読込・検証に失敗すれば手元の検証済み版を維持する。初回に日次版を読めなければ固定 ZIP を使う。

- 稼働中の再配備は `toyamaSha256` と `dailyBucket` を維持し、日次 ZIP を再初期化しない。`dailyBucket` を外して再配備すると更新関数とスケジュールが撤収され、API は固定版に戻る。
- 異常時は `RefreshSchedule` を無効化し、実行中の更新が終わってから `RefreshFunctionName` と CloudWatch の `through`・`version`・`changed` を確認する。S3 履歴から検証済み ZIP を選び、保存済み SHA-256 を照合して、現在の ETag を条件に `sha256` メタデータ付きで同じキーに復元する。60 秒以上待ち、認証済み `/health` の `x-snapshot-version` と実測を確認してから再開する。台帳は上書きしない。

[更新・再配備の手順](../../docs/aws-preview.md#更新確認と復旧)・[予測公開](../workflows/forecast-publication.md)・[地図データ配送](../workflows/map-data-delivery.md)

## 独立したイベント受付と分析基盤

- **`KanburiEventMcp`:** 東京の独立 CDK エントリー。分析・会話の CDK からは作成されない。ApplicationManaged の `/mcp` は専用 Bearer を使う。Secrets Manager が値を生成し、関数には `TOKEN_SECRET_ARN` だけを渡す。専用の `IntakeRole` はその secret の読み取り、専用ログへの書き込み、`events/` 配下の `raw/grok-x`、`raw/grok-web`、`sources/candidates`、`sources/issues`、`test` への条件付き `PutObject` のみ。受付は `If-None-Match: *` で追記し、読み取り・一覧・削除は許可しない。候補バケットは非公開、バケット所有者強制、S3 管理暗号化、TLS 必須。スタックを削除しても候補バケットと secret は保持し、ログは 7 日保持・スタック削除時に削除する。
- **イベントの派生処理:** `eventAreas=true` を明示したときだけ、別ロールの `MapEvents` が `events/raw/grok-x/` と `events/raw/grok-web/` の作成通知で起動する。同時実行は 1。読み取りと一覧は入力の 2 プレフィックスに限定し、出力は非公開の `events/derived/map-events.json` に限定する。固定 ZIP 付き検証 `preview` は `eventBucket` を明示すると JWT 必須の `GET /event-areas` で派生ファイルだけを読める。一般公開版にはつながらない。[MCP の構成](../../infra/cdk/event-mcp.ts)・[イベント受付と公開](../workflows/event-intake-and-publication.md)
- **analytics:** API と独立。S3 は全公開アクセスをブロックし TLS と S3 管理暗号化を使う。Athena の専用 workgroup はクエリあたり 100,000,000 bytes。collector は毎日 03:30 JST、既定で `DISABLED`、Scheduler のリトライは最大 1 回、最大イベント年齢は 30 分。日次 analytics は既存 forecast／analytics バケットをパラメータ参照し、ストレージを新設しない。`Enabled` は既定で `false`、有効時だけ毎日 09:10 JST に起動し、Lambda と Scheduler のリトライは 0 回。日次 analytics の Scheduler の終了は公開 ZIP 更新と同じ 2027-01-12 10:00 JST。

## 画面だけの再配備と公開停止

1. API を変えない場合は既存スタックの出力（分析 `ApiEndpoint`、会話 `ConversationOrigin`、Cognito の pool/client と `LoginOrigin`）を再利用し、画面をビルドして `index.html` と `assets/` の ZIP を手動配備する。通常日の初回と再訪で `GET /map-bootstrap` が各 1 回か確認する。直接選択を変更する場合は、先に互換性を保った会話 API を配備し、切り戻しは画面 ZIP を先に戻す。
2. 音声入力の初回は画面 ZIP より先に Amplify で `Cross-Origin-Opener-Policy: same-origin` と `Cross-Origin-Embedder-Policy: require-corp` を適用する。ZIP だけでは分離されない。配備後は `window.crossOriginIsolated`、マイク、地図タイル、ログインからの復帰を確認する。
3. 公開イベントは画面ビルド後・ZIP 作成前に、日程・会場・出典を確認した受付 JSON（v2）から `apps/web/dist/assets/map-events.json` を生成する。変更しない場合は前回確認済みのファイルを入れる。これは Amplify の公開静的ファイルで、Cognito や当日 API の時間窓では保護されない。MCP の原本や非公開の派生処理と混同しない。配備後に公開 JSON を照合する。地図は初回と 15 分ごとに取得し、失敗した場合は直前の表示を維持する。
4. 緊急の公開停止は画面だけでなく、公開分析・会話の Web Function のリクエスト上限をそれぞれ `0` にする。変更後は許可 Origin の OPTIONS、通常日の認証と一括応答、期間外のゲスト拒否、S3 の最小権限とカウンターを確認する。会話の枠はメール送信や実行基盤を含む総費用の上限ではない。

[画面だけの更新手順](../../docs/aws-preview.md#画面だけを更新する)・[ローカルと AWS の検証](local-and-aws-validation.md)
