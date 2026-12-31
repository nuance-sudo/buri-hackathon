---
type: architecture
title: 勘ぶり。のシステム構成と実行時の責務
description: 公開 Web と地図・会話の別エンドポイント、および予測・分析・イベントの各処理が読み書きする成果物と所有境界を説明します。
tags: [architecture, aws, runtime, data-flow]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-31T01:09:35.706Z
sources:
  - id: openwiki-source-52ef514fe42424bed02c674c
    resource: repo://apps/event-mcp/server.ts
  - id: openwiki-source-c65aba6c434688c96851466b
    resource: repo://apps/web/src/api/client.ts
  - id: openwiki-source-0ab7d887aa62e12c6ca4ce3e
    resource: repo://apps/web/src/conversation/decision.ts
  - id: openwiki-source-ef80b3a2b9b6b8507580c355
    resource: repo://apps/web/src/conversation/map-events.ts
  - id: openwiki-source-8e8b395281c4996e784ae3b5
    resource: repo://apps/web/src/main.tsx
  - id: openwiki-source-c54867528f68858b474b0e39
    resource: repo://apps/web/src/PreviewGate.tsx
  - id: openwiki-source-41126fa7788d8d101553dd66
    resource: repo://docs/adr/0008-aws-hackathon.md
  - id: openwiki-source-01ca1244cf4e0690642609db
    resource: repo://docs/adr/0009-public-access.md
  - id: openwiki-source-853a9ac301135f66f7362f84
    resource: repo://docs/aws-analytics-real-data.md
  - id: openwiki-source-d1eead8d200b68e1165d8f17
    resource: repo://HANDOFF.md
  - id: openwiki-source-9c5cd2de04cc974251171867
    resource: repo://infra/cdk/analytics-daily.ts
  - id: openwiki-source-a29d9f4072672f71223175d0
    resource: repo://infra/cdk/analytics-data.ts
  - id: openwiki-source-10f9da325413d5be6a3f6537
    resource: repo://infra/cdk/app.ts
  - id: openwiki-source-9095b5866aa980f875019c6e
    resource: repo://infra/cdk/conversation-web.ts
  - id: openwiki-source-4078867a781ef8968c5a6e1d
    resource: repo://infra/cdk/event-mcp.ts
  - id: openwiki-source-03c1c947edc5b626ac66dede
    resource: repo://infra/cdk/toyama-pulse-api-stack.ts
  - id: openwiki-source-b9d8055988056c639c00dc24
    resource: repo://src/api/map-archive.ts
  - id: openwiki-source-cf3fc734dbea1499d4c721ad
    resource: repo://src/api/map-cache.ts
  - id: openwiki-source-3d930482db21f345024001c2
    resource: repo://src/api/map-entry.ts
  - id: openwiki-source-102875c3226fae6d9ad48b56
    resource: repo://src/api/map-web.ts
  - id: openwiki-source-7f714c939052c46a5f26fb03
    resource: repo://src/api/refresh.ts
  - id: openwiki-source-fc1dbc20671c86f51c630895
    resource: repo://src/api/toyama-archive.ts
  - id: openwiki-source-2d7c5fb169c049fd70f04072
    resource: repo://src/conversation/lambda.ts
  - id: openwiki-source-874baf86653c64daba99a9f2
    resource: repo://src/conversation/web-entry.ts
  - id: openwiki-source-cb35e1880d0d3c22a7ebd9b3
    resource: repo://src/conversation/web-server.ts
  - id: openwiki-source-fd6514752e342faf85d86855
    resource: repo://src/events/public-feed.ts
generated: { by: "openwiki/0.11.0", at: "2026-12-31T01:09:35.706Z" }
---

# 勘ぶり。のシステム構成と実行時の責務

勘ぶり。は、富山市の人流・市電・予測を React 地図で可視化します。地図の数値配信と会話は別のエンドポイントです。会話モデルの実行を地図の読み取りの前提にしないため、会話が使えないときも地図と市電（PULSE・TRAM）を利用できる設計です。[設計 ADR](../../docs/adr/0008-aws-hackathon.md#予測と任意機能)

## 実行時の構成

```mermaid
flowchart TD
    Web["公開 Web · Amplify 上の React"] -->|"地図 GET"| MapApi["PublicMap Web Function"]
    Web -->|"会話 POST"| ConvApi["ConversationWeb Web Function"]
    Web -->|"同一オリジンで取得"| StaticEvents["静的 map-events.json"]
    MapApi -->|"読み取り"| Delivery["配信用 S3 · 固定 ZIP と日次 ZIP"]
    ConvApi -->|"枠の計上"| Counters["DynamoDB · 通常日用と開催中用"]
    ConvApi -->|"必要時に呼び出し"| Models["会話モデル"]
    Forecast["予測 CPU Lambda"] -->|"保存"| Ledger["非公開 S3 · forecast/state.zip"]
    Refresh["地図の更新 Lambda"] -->|"読み取り"| Ledger
    Refresh -->|"固定版を読み日次版を更新"| Delivery
    Analytics["日次分析 Lambda"] -->|"読み取り"| Ledger
    Analytics -->|"集計と版の照合"| Query["Athena と Glue"]
    Analytics -->|"分析版と有効版ポインターを発行"| AnalyticsStore["分析用 S3 · snapshots/current.json"]
    Intake["MCP · Bearer 認証付きの非公開受付"] -->|"候補を書き込み"| Candidates["非公開 S3 · イベント候補"]
    Receipts["ローカルに用意した受付 JSON"] -->|"検証して書き出し"| StaticEvents
```

*矢印は呼び出し先または読み書きする成果物を示します。MCP 受付は画面からの読み取り経路ではなく、分析ポインターも地図配信の切替には使いません。*

[BuriKaigi の発表資料](../../docs/kanburi.html#L318-L322)は展示で使う主な技術の紹介です。上の図は、発表図の範囲に限定せず、配信 ZIP の発行、独立した分析、イベントの受付と画面配信の境界も示しています。

## 公開 Web と地図配信

公開画面は React／Vite のビルドを Amplify に手動配備します。[Web の入口](../../apps/web/src/main.tsx#L5-L17)は `VITE_PUBLIC_SITE` または `VITE_TEAM_PREVIEW` が `true` のとき `PreviewGate` に処理を渡します。公開版のゲートは通常の Cognito ログインに加え、地図 API の `GET /event/status` で開催中と確認できた場合にゲスト入口を出します。この画面分岐を共有していても、公開版とチーム版が同じ配備という意味ではありません。[運用記録](../../HANDOFF.md#L5-L7) [公開ゲート](../../apps/web/src/PreviewGate.tsx#L42-L82) [画面分岐](../../apps/web/src/PreviewGate.tsx#L136-L148)

[CDK の入口](../../infra/cdk/app.ts#L4-L22)は `deployMode=public` で東京リージョンの `KanburiPublic` を構成します。固定アーカイブの SHA-256 が必須です。`PublicMap` は Application Managed の Lambda Web Function で、公開アクセスを遮断し、暗号化・版管理を有効にした S3 の固定スナップショットと、設定時の日次 ZIP だけを取得できます。公開分岐は API Gateway の構成に進みません。[入力検証とバケット](../../infra/cdk/toyama-pulse-api-stack.ts#L34-L58) [公開地図関数](../../infra/cdk/toyama-pulse-api-stack.ts#L112-L144)

地図関数は許可 Origin の GET を扱い、通常経路では読み取りスコープ付きの Cognito アクセストークンを検証します。ゲストは開催中に限り `/event/` 配下の許可された地図ルートを使えます。開催状態を返す `/event/status` は ZIP を読みません。[地図の入口](../../src/api/map-entry.ts#L8-L16) [リクエスト分岐](../../src/api/map-web.ts#L7-L62)

地図の実行環境は、リクエストに応じて 60 秒に一度を上限に日次 ZIP を ETag で条件付き取得し、SHA-256 を検証してから読み込みます。取得・検証に失敗しても、既存のキャッシュ、なければ固定 ZIP を使用します。検索対象は ZIP 内の Parquet であり、地図の GET は Athena を呼びません。[ZIP の取得](../../src/api/map-entry.ts#L27-L41) [キャッシュ](../../src/api/map-cache.ts#L48-L69) [アーカイブ](../../src/api/map-archive.ts#L7-L27) [配信方式の設計記録](../../docs/adr/0008-aws-hackathon.md#L15-L21)

## 会話 API

ブラウザーは地図とは別に設定された `VITE_CONVERSATION_ORIGIN` へ、必要なときだけ会話リクエストを送ります。`conversationWebStack` は公開版の `ToyamaPulseEventConversationWeb` に Application Managed の Web Function を作り、通常日用・開催中用の DynamoDB カウンターを別々に構成します。非公開試行の構成では既存のカウンターを参照します。[送信先の選択](../../apps/web/src/conversation/decision.ts#L187-L196) [会話スタック](../../infra/cdk/conversation-web.ts#L10-L66)

会話の通常経路では Origin と Cognito JWT を検査し、`POST /event/conversation` は許可 Origin かつイベント開催中で、専用カウンターが設定されている場合だけ受け付けます。許可外のルート、JSON 以外、Base64 本文、空本文、サイズ上限超過は拒否します。[Web Function の認証](../../src/conversation/web-entry.ts#L14-L25) [HTTP リクエストの検査](../../src/conversation/web-server.ts#L68-L128) [会話ハンドラー](../../src/conversation/lambda.ts#L158-L196)

会話 API の責務は入力の検証、必要時のモデル呼び出し、利用枠の計上であり、地図データの配信ではありません。通常日の送信では、提供者ごとの日次枠（Decisions 1,000 回、Bedrock 200 回）と、ハッシュ化した利用者ごとの日次枠（原則 30 回）を DynamoDB のトランザクションで同時に確保します。分析専用要求では、提案された操作をサーバー側で検証してからモデル呼び出し時に枠を確保します。開催中はログイン利用者もゲストと開催中用の枠を共有します。[利用枠](../../src/conversation/lambda.ts#L23-L41) [トランザクション](../../src/conversation/lambda.ts#L74-L113) [開催時間による切替](../../src/conversation/lambda.ts#L158-L182) [分析呼び出し](../../src/conversation/lambda.ts#L272-L312)

通常日の認証済み `POST /test-log` は、処理ログとは別に同じ通常日用テーブルへ検証用の操作記録を書きます。個人枠・分析実行枠を使い切ると HTTP `429`、全体枠の上限到達や期限切れでは `410`、その他の処理失敗では `503` を返します。会話処理の例外ログにイベント本文やモデル出力は記録しません。[記録の分岐](../../src/conversation/lambda.ts#L183-L191) [例外処理](../../src/conversation/lambda.ts#L315-L324)

## 予測・地図更新・日次分析

短期の日次予測構成では EventBridge Scheduler が CPU Lambda を 1 日 6 回起動し、実測・予測・照合結果を非公開 S3 の日次台帳 `forecast/state.zip` に保存します。この台帳は地図 API の直接の入力ではありません。[予測構成](../../docs/adr/0008-aws-hackathon.md#L15-L21) [台帳の運用記録](../../HANDOFF.md#L15-L28)

別の `RefreshFunction` がこの台帳と固定スナップショット ZIP を読み、検証を通過した変更を配信用 S3 の `daily/preview.zip` に反映します。既存の日次 ZIP の ETag を条件に書き込むため、未初期化のキーや並行更新を無条件で上書きしません。`dailyBucket` を設定した場合に、Scheduler が JST `08:40` に起動し、再試行は最大 1 回です。[更新関数とスケジュール](../../infra/cdk/toyama-pulse-api-stack.ts#L76-L109) [配信 ZIP の更新処理](../../src/api/refresh.ts#L13-L38)

`ToyamaPulseDailyAnalytics` は、同じ予測台帳を読み取る別スタックです。既存の分析バケットの限定プレフィックスに Bronze／Silver／Gold、スナップショット、実行記録、Athena 問合せ結果を書き、Athena／Glue を使用します。分析バケットの `snapshots/current.json` は照合成功後に切り替える分析専用のポインターであり、地図・予測・配信用 ZIP の切替には使いません。東京リージョンの JST `09:10` スケジュールは CDK の既定で無効、再試行はありません。[日次分析スタック](../../infra/cdk/analytics-daily.ts#L11-L24) [入出力とスケジュール](../../infra/cdk/analytics-daily.ts#L39-L96) [分析版の切替](../../docs/aws-analytics-real-data.md#L103-L113)

分析ストレージを所有する `ToyamaPulseRealAnalytics` は取得ジョブを作らず、公開アクセスを遮断し SSL を強制した暗号化・版管理付き S3 と、1 クエリあたり 100 MB のスキャン上限を持つ Athena workgroup を構成します。[分析ストレージの定義](../../infra/cdk/analytics-data.ts#L5-L36)

## イベントの受付と公開

`KanburiEventMcp` は地図・会話とは別の CDK エントリーポイントです。`/mcp` は Secrets Manager のトークンで Bearer 認証する非公開受付で、候補を公開アクセス遮断済み S3 の限定プレフィックスへ書き込みます。任意の `eventAreas` 処理が生成する `events/derived/map-events.json` は、コード上の認証付きプレビュー用であり、公開 Web の配信元ではありません。[MCP スタック](../../infra/cdk/event-mcp.ts#L10-L93) [受付の認証](../../apps/event-mcp/server.ts#L117-L132) [プレビュー用の読み取り権限](../../infra/cdk/toyama-pulse-api-stack.ts#L222-L232)

公開用の書き出し処理は、ローカルに用意した受付 JSON を検証・集約し、Web ビルドの `apps/web/dist/assets/map-events.json` を置き換えます。公開画面は同一オリジンの `/assets/map-events.json` を資格情報なしで取得し、更新に失敗しても最後に読み込めたイベント表示を維持します。人流データはこれとは独立して読み込みます。[公開用 JSON の書き出し](../../src/events/public-feed.ts#L33-L68) [画面の取得分岐](../../apps/web/src/conversation/map-events.ts#L9-L10) [取得と失敗時の扱い](../../apps/web/src/conversation/map-events.ts#L28-L72)

## コードに残る別経路

`preview` は公開構成とは別の分岐です。プレビューの分析 API は API Gateway の GET ルートに Cognito オーソライザー、読み取りスコープ、許可 Origin の GET 専用 CORS を適用します。`emulator` は `us-east-1`、別アカウント設定、ブートストラップ不要の synthesizer を使います。これらはコードに残る選択肢であり、撤収済みのチーム版や旧公開 HTTP API は現行の配備図に含めません。[モード選択](../../infra/cdk/app.ts#L4-L22) [API Gateway のルート](../../infra/cdk/toyama-pulse-api-stack.ts#L197-L233) [一般公開版への一本化](../../docs/adr/0009-public-access.md#L1-L3) [旧公開 API の撤収](../../docs/adr/0008-aws-hackathon.md#L23-L27)

通常のローカル起動は固定応答、CI は合成データで検証します。理由説明・出店提案向けの Strands Harness を実モデルにつなぐのは承認後の合成評価に限定する方針です。公開用 CDK は `STRANDS_ANALYSIS=fixed` を受け付けず、Strands 比較のために Ergo の実行権限を公開版に追加しません。既存の公開会話で使う国内の Nova 2 Lite とは別の経路です。[ローカルの運用記録](../../HANDOFF.md#L9-L13) [CI と合成データ](../../docs/adr/0008-aws-hackathon.md#L40-L42) [Strands の評価範囲](../../docs/adr/0008-aws-hackathon.md#L157-L167) [会話 CDK の入力制約](../../infra/cdk/conversation-web.ts#L10-L16)

## 変更時に守る境界

- 地図に新しい値を出すときは、予測台帳を直接公開せず、検証済みの配信 ZIP に反映します。分析版の切替を地図の配備条件にしません。
- 地図の読み取り権限と会話のモデル・利用枠の権限は別に管理します。イベント候補の受付は、公開用 JSON の生成や Web 配備とは別に扱います。
- 合成比較やローカル固定応答には実データや公開版の認証情報を持ち込みません。実モデルの採用前には送信範囲の承認、費用・応答時間の再評価を行います。

関連: [AWS 配備とガードレール](../operations/aws-deployment-and-guardrails.md) · [地図データ配信](../workflows/map-data-delivery.md) · [会話リクエスト](../workflows/conversation-request.md) · [予測の発行](../workflows/forecast-publication.md) · [分析の更新](../workflows/analytics-refresh.md) · [イベントの受付と公開](../workflows/event-intake-and-publication.md) · [版付きデータ契約](../concepts/versioned-data-contract.md)
