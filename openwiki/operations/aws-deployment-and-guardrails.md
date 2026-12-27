---
type: operations-guide
title: AWS デプロイ、アクセス制御、運用ガードレール
description: CDK のデプロイモードとリソース境界、Cognito/API のアクセス制御、イベント公開時の利用制限、日次更新と安全な運用上の制約を説明します。
tags: [aws, cdk, security, operations, cognito, deployment]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T00:06:47.290Z
sources:
  - id: openwiki-source-01ca1244cf4e0690642609db
    resource: repo://docs/adr/0009-public-access.md
  - id: openwiki-source-9c5cd2de04cc974251171867
    resource: repo://infra/cdk/analytics-daily.ts
  - id: openwiki-source-e0698ba09ee9f976e40b0718
    resource: repo://infra/cdk/analytics.ts
  - id: openwiki-source-10f9da325413d5be6a3f6537
    resource: repo://infra/cdk/app.ts
  - id: openwiki-source-9095b5866aa980f875019c6e
    resource: repo://infra/cdk/conversation-web.ts
  - id: openwiki-source-481dff72e0e4599f25fa7388
    resource: repo://infra/cdk/conversation.ts
  - id: openwiki-source-c3bab869af344a20c2d865db
    resource: repo://infra/cdk/preview.ts
  - id: openwiki-source-03c1c947edc5b626ac66dede
    resource: repo://infra/cdk/toyama-pulse-api-stack.ts
  - id: openwiki-source-5bb827d8c67c0c7e8da39f73
    resource: repo://src/api/event-access.ts
  - id: openwiki-source-65e1676c164a4235ca8cbb2e
    resource: repo://src/api/preview-auth.ts
  - id: openwiki-source-2d7c5fb169c049fd70f04072
    resource: repo://src/conversation/lambda.ts
generated: { by: "openwiki/0.11.0", at: "2026-12-27T00:06:47.290Z" }
---

# AWS デプロイ、アクセス制御、運用ガードレール

このページは AWS 上で公開できる範囲を定義する運用ガイドである。preview は合成（synthetic）スナップショットを使える。一般公開では承認済みの固定配信用アーカイブと、必要時の派生した日次配信用 ZIP だけを提供し、原本・非公開台帳・秘密情報を配信しない。実データを新たに公開経路へ追加したり、無制限に利用できる有料モデルを公開したりしない。システム全体の構成は[システム概要](../architecture/system-overview.md)を、ローカル／AWS 検証は[ローカルと AWS の検証](local-and-aws-validation.md)を参照する。

## デプロイモードとリソース境界

`ToyamaPulseApiStack` は `emulator`、`preview`、`publicSite` を明示的に受け取る。`toyamaSha256` は非エミュレータの preview にのみ指定でき、`dailyBucket` はさらにそのハッシュを必要とする。`publicSite` は preview かつ固定アーカイブのハッシュがなければ失敗する。これは、任意のデータを「公開」構成へ持ち込まないためのデプロイ時検証である。

- **aws**: `deployMode` を省略したときの通常 API スタックである。preview 用の Cognito／Amplify 境界は作らず、必要な許可 Origin は `allowedOrigin` context で明示する。
- **emulator**: Lambda コードを CDK アセットではなく、パラメータで指定した既存 S3 バケット／キーから取得する。`us-east-1` の bootstrapless synthesizer を使い、preview 固有のアーカイブ・日次バケット指定とは組み合わせない。
- **preview**: Amplify の `preview` ブランチ、Cognito ユーザープール、`toyama-preview/read` スコープを作り、HTTP API はその authorizer と scope をデフォルトにする。通常の preview は合成スナップショット版 `synthetic-v1` を基準にできる。Amplify ブランチは自動ビルドを有効にしないため、承認・検証済みの成果物を明示的に配備する。
- **publicSite**: preview の特殊化であり、承認済み SHA-256 固定アーカイブを必須とする。公開マップは WebFunction として構成され、読取り権限は当該固定 `preview.zip` と、設定時の `daily/preview.zip` だけに絞る。
- **analytics**: API／preview と独立したスタックである。S3 は全公開アクセスをブロックし TLS と S3 管理暗号化を強制する。Athena は専用 workgroup でクエリごとのスキャンを 100 MB で打ち切る。

```mermaid
flowchart TD
  Browser["Browser"] --> Preview["Amplify preview"]
  Preview --> Cognito["Cognito access token"]
  Cognito --> Api["Preview API"]
  Api --> Snapshot["Private snapshot bucket"]
  Browser --> PublicWeb["Public map WebFunction"]
  PublicWeb --> Archive["Approved fixed archive"]
  Browser --> EventWeb["Event conversation WebFunction"]
  EventWeb --> Counters["Dedicated event counters"]
  Scheduler["EventBridge Scheduler"] --> Refresh["Daily refresh Lambda"]
  Refresh --> Snapshot
```

この図は、preview の認証済み API、固定アーカイブのみを読む公開マップ、イベント会話、日次リフレッシュを別経路として示す。

## Cognito と API の二重チェック

preview 用 Cognito クライアントは authorization code grant を使い、アクセストークンと ID トークンは 10 分、リフレッシュトークンは 1 時間である。リソースサーバーは `toyama-preview/read` を定義する。

API Gateway の authorizer は user pool とクライアントを指定し、`toyama-preview/read` を要求する。Lambda 側の `checkPreviewAccess` も、要求 Origin が許可 Origin と完全一致すること、`token_use` が `access` であること、`client_id` 一致、同 scope の存在を確認する。ゲートウェイまたは Cognito verifier がトークン妥当性を先に検証する前提であり、アプリ内チェックだけでトークン検証を代替してはならない。

通常の会話 API は `POST /conversation` に JWT authorizer と同じ scope を付け、CORS は設定済み preview origin の POST と `authorization`／`content-type` に限定する。ルートのスロットルは burst 6、rate 3 である。

## 会話機能の秘密・地域・費用境界

会話スタックはアカウント番号、`ap-northeast-1` の Secrets Manager ARN、承認済み Amplify preview origin、Cognito pool/client、将来 24 時間以内の試行終了時刻を検証してから作成する。モデル ID は `jp.amazon.nova-2-lite-v1:0` に固定される。Lambda にはその特定 secret の `secretsmanager:GetSecretValue`、カウンターテーブルの `dynamodb:UpdateItem`、指定 inference profile と東京・大阪リージョンの対応 foundation model に対する `bedrock:InvokeModel` のみを付与する。secret 値を環境変数やログへ置かない。

通常の API 版会話 Lambda は 19 秒 timeout、512 MB で、試行カウンター用 DynamoDB テーブルを従量課金で作る。WebFunction 版も同じ timeout、環境ごとの最大同時実行数 4、最大環境数 2、rate limit 100 を設定する。これは公開を「無制限の有料推論」にしないための上限であり、緩和はコスト・負荷レビューを経て行う。

## イベント公開の時間窓とクォータ

一般公開版は通常日にはメールアドレス確認済みの Cognito 利用者が使い、イベント日にはゲスト入口を提供する。イベントモードは `PUBLIC_EVENT=burikaigi2027` を明示した WebFunction でのみ有効である。匿名の `POST /event/conversation` は設定済み origin からだけ受け、2027-01-09 00:00 JST 以上かつ 2027-01-10 00:00 JST 未満、かつ専用イベントカウンターテーブルがあるときだけ処理する。それ以外は `410` を返す。通常モードの認証済み要求は、イベント期間中もゲスト要求と同じイベント予算を共有する。

会話 Lambda は DynamoDB の条件付き更新で予約してから処理する。通常試行の全体上限は `decisions` 1000、`bedrock` 200 であり、開始済み試行の deadline はデプロイ変更で延長できない。イベント終了後の public daily モードでは JST 日単位で、ユーザーごとに submit 30 回、全体の provider 上限を適用し、管理者が明示的に exempt したユーザーだけ個人上限を越えられる。上限到達は `429`、期限切れは `410` として扱う。

## 日次収集・更新と保持

analytics スタックの collector スケジュールは `Asia/Tokyo` の毎日 03:30 だが、既定で `DISABLED` である。リトライは最大 1 回、最大イベント年齢は 30 分である。日次 analytics ジョブは既存の forecast／analytics バケットをパラメータ参照し、ストレージを作らない。`Enabled` の既定は `false` で、明示的に有効化したときだけ毎日 09:10 JST に実行される。Lambda のリトライは 0 回である。

固定アーカイブと日次バケットを設定した preview では、refresh Lambda が `forecast/state.zip`、固定 `preview.zip`、および snapshot バケットの `daily/preview.zip` だけを読書きする。公開 API はこの固定 ZIP と日次 ZIP だけを読むため、原本と非公開台帳を公開バケットや API 権限へ加えてはならない。Scheduler は毎日 08:40 JST に起動し、最大 1 回だけリトライする。各日次スケジュールは 2027-01-12T01:00:00.000Z を終了日としており、イベント後に自動実行が継続しないようにする。

## ロールバックと安全な変更

1. **公開停止を優先する。** イベントを止めるときは `PUBLIC_EVENT` を無効にするか、スケジュール／WebFunction の公開経路を停止する。期限外リクエストが `410` になることを確認する。
2. **固定アーカイブを差し替える。** publicSite の更新は新しい承認済み SHA-256 を指定して再デプロイする。ハッシュのない公開構成や、実データを指す新規 S3 権限を追加しない。
3. **日次更新を止める。** daily analytics は `Enabled=false`、collector は既定の `DISABLED` を維持する。refresh を止める必要がある場合は Scheduler を無効化し、最後に検証済みの固定アーカイブを提供し続ける。
4. **変更後に境界を再確認する。** バケットの Block Public Access、TLS 強制、最小 S3 prefix、Cognito scope、Origin/CORS、API throttling、DynamoDB カウンター、Secret ARN のリージョンを確認する。ロールバックでも secret を出力・ログ・クライアントへ移してはならない。

地図のデータ配送の公開境界は[地図データ配送](../workflows/map-data-delivery.md)、予測公開の固定成果物と更新は[予測公開](../workflows/forecast-publication.md)、会話のアプリケーション処理は[会話リクエスト](../workflows/conversation-request.md)を参照する。
