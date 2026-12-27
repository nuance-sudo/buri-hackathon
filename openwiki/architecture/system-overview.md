---
type: architecture
title: システムアーキテクチャと実行時境界
description: React 地図、認証付き分析 API、会話 API、定期実行ジョブ、S3／DynamoDB、および CDK スタックの責務と境界を説明します。
tags: [architecture, aws, runtime, data-flow]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T00:06:47.290Z
sources:
  - id: openwiki-source-41126fa7788d8d101553dd66
    resource: repo://docs/adr/0008-aws-hackathon.md
  - id: openwiki-source-9c5cd2de04cc974251171867
    resource: repo://infra/cdk/analytics-daily.ts
  - id: openwiki-source-a29d9f4072672f71223175d0
    resource: repo://infra/cdk/analytics-data.ts
  - id: openwiki-source-10f9da325413d5be6a3f6537
    resource: repo://infra/cdk/app.ts
  - id: openwiki-source-9095b5866aa980f875019c6e
    resource: repo://infra/cdk/conversation-web.ts
  - id: openwiki-source-03c1c947edc5b626ac66dede
    resource: repo://infra/cdk/toyama-pulse-api-stack.ts
  - id: openwiki-source-7f714c939052c46a5f26fb03
    resource: repo://src/api/refresh.ts
  - id: openwiki-source-94d508c9543af6ae9dfcaee3
    resource: repo://src/api/toyama-lambda.ts
  - id: openwiki-source-2d7c5fb169c049fd70f04072
    resource: repo://src/conversation/lambda.ts
generated: { by: "openwiki/0.11.0", at: "2026-12-27T00:06:47.290Z" }
---

# システムアーキテクチャと実行時境界

勘ぶり。は、富山市の人流・市電・予測を React 地図で可視化し、同じ配信データを使って会話で条件を解釈・分析するアプリケーションです。公開／プレビューでは、画面・地図 API・会話 API・日次ジョブを分け、地図の数値配信を会話モデルの実行から独立させます。したがって任意の会話・分析機能が停止しても、地図と市電（PULSE・TRAM）を利用できることが設計上の前提です。[設計 ADR](../../docs/adr/0008-aws-hackathon.md#予測と任意機能)

## 実行環境の全体像

```mermaid
flowchart TD
    Browser["React map browser"] -->|"authenticated GET"| MapApi["map Web Function"]
    Browser -->|"conversation POST"| ConvApi["conversation Web Function"]
    MapApi -->|"read archive"| Snapshot["S3 snapshot archive"]
    ConvApi -->|"quota updates"| Quota["DynamoDB quota table"]
    Scheduler["EventBridge Scheduler"] --> Refresh["daily refresh Lambda"]
    Refresh -->|"validate and publish"| Snapshot
    Forecast["forecast jobs"] -->|"private state"| PrivateData["private S3 ledger"]
    Refresh -->|"read forecast state"| PrivateData
    PrivateData -->|"immutable input"| Analytics["daily analytics Lambda"]
    Analytics -->|"publish versions"| AnalyticsData["analytics S3 and Athena"]
    Local["local and CI"] --> Fixed["fixed synthetic responses"]
    Synthetic["synthetic comparison"] --> Fixed
```

*公開／プレビューの地図・会話実行系は、合成比較および固定応答を使うローカル／CI 経路から分離される。*

### 3 つの経路を混同しない

- **公開／プレビュー実行系**: CDK の `deployMode` は `preview` と `public` を東京リージョンに置き、公開モードでは固定アーカイブの SHA-256 指定を必須にします。公開地図は Application Managed 認証の `WebFunction` として、S3 上の固定・日次アーカイブを読みます。[CDK エントリーポイント](../../infra/cdk/app.ts#L5-L20) [地図関数の構成](../../infra/cdk/toyama-pulse-api-stack.ts#L110-L147)
- **合成比較経路**: 会話の理由説明・出店提案の実モデル接続は承認後の合成評価に限定されます。公開版は国内の Nova 2 Lite を維持し、国外処理の可能性がある Ergo の実行権限を追加しません。[ADR](../../docs/adr/0008-aws-hackathon.md#会話地図の増減理由と出店提案に-strands-harness-を使う)
- **ローカル／CI 経路**: 通常のローカル起動と CI は固定応答を使います。CDK の `emulator` モードは `us-east-1` とブートストラップ不要の synthesizer を設定するため、AWS 公開／プレビューの構成とは別です。[ADR](../../docs/adr/0008-aws-hackathon.md#会話地図の判定と分析) [CDK エントリーポイント](../../infra/cdk/app.ts#L6-L21)

## 地図データ配信の境界

分析 API／地図関数は **読み取り専用の配信面**です。通常のプレビューは API Gateway の GET ルートとして分析 Lambda を公開し、Cognito のオーソライザーと読み取りスコープ、許可 Origin の CORS を適用します。公開サイトでは代わりに `PublicMap` Web Function を使います。[スタック](../../infra/cdk/toyama-pulse-api-stack.ts#L140-L221)

S3 の `SnapshotBucket` は公開アクセスを遮断し、暗号化とバージョニングを有効にします。地図関数は固定スナップショットと、構成された場合の日次アーカイブだけを取得できます。実行環境内では日次アーカイブを最大 60 秒ごとに ETag で確認し、妥当な SHA-256 メタデータを持つアーカイブだけをロードします。新しいアーカイブのロードに失敗しても、既にキャッシュされたデータを返せます。[S3 と IAM](../../infra/cdk/toyama-pulse-api-stack.ts#L55-L64) [関数の限定権限](../../infra/cdk/toyama-pulse-api-stack.ts#L128-L146) [アーカイブ切替](../../src/api/toyama-lambda.ts#L11-L39)

日次更新は地図 API と別の `RefreshFunction` です。これは非公開の日次状態 `forecast/state.zip` と固定プレビュー ZIP を読み、配信用バケットの日次キーへ読み書きします。EventBridge Scheduler が JST `08:40` に起動し、失敗時の再試行は最大 1 回です。予測ジョブ自身には配信権限を与えず、検証・公開をこの関数に集約することで、予測発行の障害を地図配信から切り離します。[更新関数とスケジュール](../../infra/cdk/toyama-pulse-api-stack.ts#L76-L108) [設計判断](../../docs/adr/0008-aws-hackathon.md#固定プレビューと日次更新)

## 会話 API の境界

会話 Lambda は分析データを配信する役割ではなく、リクエストのアクセス制御、入力検証、モデル呼出し、利用枠の計上を担います。通常の経路では Origin と Cognito JWT を検査し、イベント向けの `POST /event/conversation` は開催時間中かつ許可 Origin の場合だけ扱います。本文は JSON でサイズ上限内でなければなりません。[会話ハンドラー](../../src/conversation/lambda.ts#L168-L206)

DynamoDB はモデル提供者ごとの全体枠と、ユーザーをハッシュ化した日次枠をトランザクションで同時に増やす利用枠ストアです。通常値は Decisions が 1,000 回、Bedrock が 200 回、個人枠は 30 回です。枠を使い切る・期限切れ・入力／実行の失敗時に、モデル出力やイベント本文をログへ出さず、それぞれ HTTP `429`、`410`、`503` を返します。[カウンター更新](../../src/conversation/lambda.ts#L23-L113) [エラー応答](../../src/conversation/lambda.ts#L284-L296)

会話の分析実行は、サーバーが検証済み操作を受けてから予約します。分析専用リクエストではユーザー枠と Bedrock 枠をまとめて確保し、固定応答構成ではモデルを実行せずにルーティングします。これは地図 API の S3 読み取り経路と、会話の DynamoDB／モデル経路を別々にスケール・停止・検証できるようにする境界です。[会話ルーティング](../../src/conversation/lambda.ts#L247-L283)

## ジョブ、保存先、CDK の責務

日次予測は EventBridge Scheduler が CPU Lambda を 1 日 6 回起動し、実測・予測・照合結果を非公開 S3 の日次台帳に保存します。配信 API はその台帳を直接読むのではなく、固定版と日次版の ZIP を DuckDB で検索します。[ADR の基本構成](../../docs/adr/0008-aws-hackathon.md#基本構成と移行順)

実データ分析は別の `ToyamaPulseDailyAnalytics` スタックです。この Lambda は予測バケットの `forecast/state.zip` を読むだけの権限で、分析バケットには Bronze／Silver／Gold、スナップショット、実行記録、Athena 問合せ結果の限定プレフィックスにだけ読み書きします。東京リージョンで JST `09:10` に起動し、既存の有効版を確認してから Athena／Glue を使って新しい分析版を発行します。スケジュールは既定で無効化でき、再試行はしません。[日次分析スタック](../../infra/cdk/analytics-daily.ts#L12-L16) [限定 IAM と分析サービス](../../infra/cdk/analytics-daily.ts#L39-L78) [スケジュール](../../infra/cdk/analytics-daily.ts#L80-L100)

分析ストレージだけを作る `ToyamaPulseRealAnalytics` は、公開アクセスを遮断した暗号化・版管理 S3 と、スキャン上限 100 MB の Athena workgroup を所有します。これは既存の日次ジョブの取得責務を引き継がない、データ／クエリ専用のスタックです。[分析データスタック](../../infra/cdk/analytics-data.ts#L5-L36)

CDK の `ToyamaPulseApiStack` は、モード判定、スナップショット S3、地図配信 API／Web Function、日次更新 Lambda とスケジュールを組み立てます。`public`、`preview`、`aws`、`emulator` は同一ソースから選びますが、公開アクセスには承認済み固定アーカイブを要求し、エミュレーターには別アカウント・リージョン設定を使います。会話は別の `conversationWebStack` が Application Managed Web Function と DynamoDB カウンターを構成します。このように地図配信、日次分析、会話は別スタック／別エントリーポイントで所有します。[スタックの入力検証](../../infra/cdk/toyama-pulse-api-stack.ts#L34-L53) [CDK アプリ](../../infra/cdk/app.ts#L1-L22) [会話スタック](../../infra/cdk/conversation-web.ts#L10-L53)

## 変更時の指針

1. 地図へ新しい値を出す変更では、予測台帳を直接地図 API に接続せず、更新 Lambda が検証して配信アーカイブへ反映する境界を保ちます。
2. 地図 API の認証・Origin・S3 の最小権限と、会話 API の JWT・DynamoDB 枠・モデル枠を一つの権限面に統合しません。
3. 合成比較やローカル固定応答を公開データ・認証情報に接続しません。実モデルの採用は、合成評価、送信範囲の承認、費用・応答時間の再評価を満たしてから判断します。[ADR](../../docs/adr/0008-aws-hackathon.md#会話地図の増減理由と出店提案に-strands-harness-を使う)

関連: [版付きデータ契約](../concepts/versioned-data-contract.md) · [AWS 配備とガードレール](../operations/aws-deployment-and-guardrails.md) · [会話リクエスト](../workflows/conversation-request.md) · [地図データ配信](../workflows/map-data-delivery.md)
