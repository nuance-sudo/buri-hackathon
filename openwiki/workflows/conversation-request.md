---
type: ワークフロー
title: 会話の解釈・安全な状態変更・分析
description: 会話の候補選択と分析をサーバーに委ねつつ、ブラウザーが地図の選択を確定し、固定された地図データから数値を求める流れを説明する。公開版・イベント・ローカルの実行経路と、上限到達や失敗時の扱いも扱う。
tags: [conversation, map-state, decisions, bedrock, quotas]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T00:06:47.290Z
sources:
  - id: openwiki-source-90c85ff13a1a30786e3d6661
    resource: repo://apps/web/src/conversation/analysis-sample.ts
  - id: openwiki-source-4d4e6f30f58a8502b3347ffd
    resource: repo://apps/web/src/conversation/conversation.js
  - id: openwiki-source-a841f751abd5b75549c81734
    resource: repo://apps/web/src/conversation/ConversationMap.tsx
  - id: openwiki-source-c04d505bd7504a40534465a1
    resource: repo://apps/web/src/conversation/ConversationPanel.js
  - id: openwiki-source-0ab7d887aa62e12c6ca4ce3e
    resource: repo://apps/web/src/conversation/decision.ts
  - id: openwiki-source-6c42a1fcbb1dc71b3f543111
    resource: repo://apps/web/src/conversation/read-tools.ts
  - id: openwiki-source-da55ff054d66eb6075b848be
    resource: repo://apps/web/src/conversation/selection-state.ts
  - id: openwiki-source-f6e447af5db5551eb98e219d
    resource: repo://apps/web/src/conversation/shared-read.ts
  - id: openwiki-source-e1b1de3961387edf4239fed0
    resource: repo://apps/web/src/conversation/snapshot.ts
  - id: openwiki-source-65e1676c164a4235ca8cbb2e
    resource: repo://src/api/preview-auth.ts
  - id: openwiki-source-0680c8a422153cf8c78288a6
    resource: repo://src/conversation/analysis.ts
  - id: openwiki-source-500d33c850079ad1e11e1db4
    resource: repo://src/conversation/condition-decision.ts
  - id: openwiki-source-b3d5442b8b0ebb5451de1ede
    resource: repo://src/conversation/contract.ts
  - id: openwiki-source-2605f39c5ddf03aacabc4fd1
    resource: repo://src/conversation/direct-request.ts
  - id: openwiki-source-89cc40bab39d0e6758b06c8f
    resource: repo://src/conversation/dispatch.ts
  - id: openwiki-source-bb7a99ee2145382cc351cf02
    resource: repo://src/conversation/harness.mts
  - id: openwiki-source-2d7c5fb169c049fd70f04072
    resource: repo://src/conversation/lambda.ts
  - id: openwiki-source-85ca8b379dc006c5d351835a
    resource: repo://src/conversation/operations.ts
  - id: openwiki-source-dd8b3b481566dafa0c4c4a6c
    resource: repo://src/conversation/router.ts
  - id: openwiki-source-cb35e1880d0d3c22a7ebd9b3
    resource: repo://src/conversation/web-server.ts
  - id: openwiki-source-7cde63dc05bd85725858e5f6
    resource: repo://tests/conversation-operations.test.ts
  - id: openwiki-source-712adb3ce082714e32c57251
    resource: repo://tests/conversation-routing.test.ts
  - id: openwiki-source-6d2c821ee78bf10b6b4e27ca
    resource: repo://tests/conversation-state.test.ts
generated: { by: "openwiki/0.11.0", at: "2026-12-27T00:06:47.290Z" }
---

# 会話の解釈・安全な状態変更・分析

会話の解釈と、地図の状態を確定する処理は別です。サーバーは候補の選択、確認質問、履歴参照、分析方針を返します。ブラウザーは操作を検証し、その画面が固定している地図データから表示する数値を求めます。モデル出力が地図の状態や数値を直接書き換えることはありません。[地図データの配信](map-data-delivery.md)も参照してください。

```mermaid
sequenceDiagram
    participant Web as ブラウザー
    participant API as 会話 API
    participant Provider as Decisions または Bedrock
    opt サーバーに問い合わせる経路
        Web->>API: 発話と候補または履歴を送る
        opt モデルを使う経路
            API->>Provider: 制約付きの選択や解釈を求める
            Provider-->>API: 選択結果を返す
        end
        API-->>Web: 選択・参照・確認または分析計画
    end
    Web->>Web: 応答と操作を検証し固定データから表示を計算
```

会話 API への問い合わせから、ブラウザーでの検証と表示までの責務分担。

## 地図の状態と読み取り

地図が保持するのは確定済みの選択だけです。下書き、確認待ちの質問、回答固有の条件は会話パネル側に残ります。返答を採用できるのは、開始時のリクエスト ID・地図データのバージョン・選択のリビジョンが現在と一致し、キャンセルされていない場合だけです。地点選択は日付や時間帯・属性を維持して対象範囲だけを置き換えます。時刻選択は時間帯の集計や時刻ペアを単一時刻に戻しますが、日付を基準とする比較とは独立です。再生中の時刻更新はモデル呼び出しも会話履歴の追加も行いません。[地図コンポーネント](../../apps/web/src/conversation/ConversationMap.tsx#L27-L95)・[選択状態](../../apps/web/src/conversation/selection-state.ts#L5-L71)

同じスナップショット・データソースの同一キーを同時に読む場合は、進行中の読み取りを共有します。片方がキャンセルしても残りの読み手がいる限り読み取りを続け、全員が取り消した場合に読み取り元を中断します。[共有読み取り](../../apps/web/src/conversation/shared-read.ts#L1-L36)

集計の時間枠は JST の両端を含み、途中に欠測が一つでもあれば合計・平均は欠測になります。指定された二時刻だけの差には、中間の欠測は影響しません。差は「比較先 − 基準」、変化率の分母は基準値です。基準値がゼロでも差は計算できますが、変化率は出しません。[演算の実装](../../src/conversation/operations.ts#L1-L23)・[演算テスト](../../tests/conversation-operations.test.ts#L21-L49)

## 候補と履歴から振り分ける

ブラウザーは現在の選択 `base`、発話から組み立てた `candidate`、必要な操作、根拠となる文字範囲を持つ候補を用意します。条件ごとに `KEEP`（維持）、`SET`（指定）、`CLEAR`（解除）、`UNKNOWN`（未確定）を区別し、`SET` は提示済みの候補 ID を選びます。根拠は今回の発話または確認中の直前の発話です。セッション全体は端末に残し、通常ターンには現発話と選択を優先しつつ、16 KiB の本文枠に収まる新しい質問を送ります。`dispatch` は直近 8 件の状態・操作の要約、`directSpans` は直近 3 件までの発話を使います。[ブラウザーの判定](../../apps/web/src/conversation/decision.ts#L28-L42)・[ターン契約](../../src/conversation/contract.ts#L6-L28)・[条件の選択肢](../../src/conversation/condition-decision.ts#L9-L50)

公開版の選択的ルーティングでは、端末で条件が確定する読み取りは原則として端末で処理し、履歴の参照は `dispatch`、誤読の可能性がある発話の抽出は `directSpans` に振り分けます。抽出結果は元の発話に照らして検証・再解釈するため、語句を選べたことだけでは不足条件や利用できないデータを補えません。[公開版のルーティング](../../apps/web/src/conversation/decision.ts#L116-L228)・[抽出の検証](../../apps/web/src/conversation/decision.ts#L245-L304)

`dispatch` は `execute`・`restore`・`reuse`・`interpret`・`analyze`・`clarify` を区別します。履歴の解釈は地点・日付・時刻・属性ごとの履歴インデックスに制限されます。比較対象を尋ねる経路では、現地点とは別の単一地点で、日付・属性・指標・時間枠が一致する実測の履歴だけを候補にします。Decisions が比較先を特定できず `none` を選んだ場合も、Bedrock がその候補内の地点を一つだけ指せなければ聞き返します。復元・履歴解釈では、ブラウザーが同じスナップショットの履歴を照合し、発話で指定した項目と復元先のデータがすべて有効なときだけ適用します。`directSpans` は辞書で抽出した語句を使う別の送信経路で、不正な選択や抽出処理の候補・本文の制約超過は `ask: true` として返します。[dispatch](../../src/conversation/dispatch.ts#L4-L64)・[ブラウザー側の復元](../../apps/web/src/conversation/conversation.js#L881-L952)・[直接解釈](../../src/conversation/direct-request.ts#L7-L49)

通常のターンで必要な条件が欠けていれば聞き返します。Decisions の信頼度が閾値以下・未提示、または選択が発話の根拠と衝突する場合、レビューを有効にしていれば Bedrock に該当項目だけを再確認させ、解消しなければ聞き返します。追加レビューは既定では無効です。条件候補を使わない経路にも、送信時に提示済みの選択肢だけを Bedrock に解決させる分岐があります。失敗やキャンセルを別のモデル呼び出しでやり直すことはありません。[ルーター](../../src/conversation/router.ts#L34-L116)・[選択肢による解決と失敗処理](../../src/conversation/router.ts#L129-L222)・[振り分けテスト](../../tests/conversation-routing.test.ts#L79-L168)

## 操作の検証と任意の分析

ブラウザーは応答スキーマを検査し、目的と手元の条件から必要な操作を再導出します。ツール名・操作が想定と違う応答は拒否し、移動前には地点が読み込み済みデータに属することを確認します。プレビューは候補の提示だけで、送信後も必要なデータを読み込んでから確定します。聞き返しや利用できない条件では地図を維持します。通過数・集計・前週比較などは固定されたスナップショットに対するブラウザーの読み取りです。追加取得の応答が別バージョンなら混ぜずに拒否します（バージョンなしのローカル予測は例外）。[応答の検証](../../apps/web/src/conversation/decision.ts#L348-L446)・[確定までの処理](../../apps/web/src/conversation/ConversationPanel.js#L287-L366)・[読み取りツール](../../apps/web/src/conversation/read-tools.ts#L23-L62)

分析は送信時のみです。公開版の端末判定経路では、通常の計算は端末で行い、検証済みの説明・おすすめを `analysisOnly` として委譲できます。Bedrock の応答は想定したツールと操作に一致する必要があり、実測値や生成した説明文を返す経路ではありません。[分析の委譲](../../apps/web/src/conversation/decision.ts#L329-L347)・[分析のルーティング](../../src/conversation/router.ts#L167-L202)

これとは別に、合成データでの試行には Strands Harness 経路があります。地図と同じバージョン・地点・条件から作った限定サンプルだけを使い、固定応答でも承認済み Bedrock 試行でも同じ検証を通します。組み込みツールやセッションを無効にし、最大 3 ターン・10 読み取りで、前週・普段・時刻別・周辺状況のうち目的に合う読み取りだけを許可します。返す分析計画はバージョン・読み取り参照・着目点に限られ、ブラウザーも根拠の整合を検証して表示します。雨や催しは追加確認の着目点であって、原因の断定ではありません。[合成サンプル](../../apps/web/src/conversation/analysis-sample.ts#L7-L42)・[Harness](../../src/conversation/harness.mts#L56-L106)・[分析の検証](../../src/conversation/analysis.ts#L26-L97)

## 実行環境と失敗時の扱い

イベント用の `POST /event/conversation` は設定済み Origin とイベント期間を確認します。一方、`POST /conversation` はプレビューアクセスを検査し、イベント開催中は認証済みリクエストもゲストと同じ上限を使います。イベント外の公開版では認証済みの送信を扱い、公開版のリクエストに分析用サンプルは受け付けません。[Lambda の入口](../../src/conversation/lambda.ts#L155-L209)

JST 日次の公開枠では、サーバーに委譲する送信はユーザーあたり原則 30 回です。ユーザー枠と最初のプロバイダー枠は DynamoDB の同一トランザクションで確保し、管理者の免除は個人枠にだけ適用します。プロバイダー上限は Decisions 1,000、Bedrock 200 で、イベント中はイベント全体の枠です。分析実行枠は別で、日次ユーザーあたり 3、イベント全体で 100 です。分析実行枠の 1 回は Harness 内の個々の読み取りではなく、ループ全体に対応します。[枠の予約](../../src/conversation/lambda.ts#L23-L147)・[分析実行枠](../../src/conversation/lambda.ts#L210-L275)・[分析上限](../../src/conversation/analysis.ts#L5-L5)

ローカルのループバック用 HTTP ハンドラーは、同一 Origin の JSON `POST` を受け、モデルを渡さなければ固定応答でターンを処理します。対象となる合成サンプルには固定 Harness も使えます。Lambda にも公開モードではない場合に `STRANDS_ANALYSIS=fixed` を選べる試行経路があります。サーバー側の応答期限はプレビュー 4 秒、その他 15 秒です。[ローカル HTTP ハンドラー](../../src/conversation/router.ts#L226-L251)・[Lambda の試行設定](../../src/conversation/lambda.ts#L200-L208)

| 状態 | 扱い |
| --- | --- |
| `400` / `413` | 不正なリクエストは `400`。本文が大きすぎる場合、Lambda ハンドラーは `400`、ローカルおよび公開 HTTP ラッパーは `413`。 |
| `401` / `403` | 認証・アクセス条件を満たさない。チーム・公開版クライアントは `401` で認証失効を通知する。 |
| `410` | イベント・試行の期間終了、またはプロバイダー枠の上限。画面では条件から地図を操作できることを案内する。 |
| `429` | `DAILY_USER_LIMIT`、`AGENT_DAILY_LIMIT`、`AGENT_EVENT_LIMIT` を区別する。分析枠に達しても通常の質問や地図操作は利用できる。 |
| `503` / タイムアウト | 処理失敗または利用不可。現在の地図に応答を反映せず、期限超過や一般的な失敗を表示する。 |

振り分けだけを問い合わせる `dispatch` は、認証・アクセスや上限のエラーを伝播しますが、それ以外の失敗や不正な応答は振り分け未確定として扱えます。[Lambda のステータス](../../src/conversation/lambda.ts#L155-L209)・[例外の変換](../../src/conversation/lambda.ts#L286-L296)・[公開 HTTP ラッパー](../../src/conversation/web-server.ts#L93-L115)・[ブラウザーの応答処理](../../apps/web/src/conversation/decision.ts#L101-L155)・[画面のエラー表示](../../apps/web/src/conversation/ConversationPanel.js#L185-L245)

ローカルと AWS の確認方法は[ローカル・AWS 検証](../operations/local-and-aws-validation.md)、公開設定は [AWS デプロイとガードレール](../operations/aws-deployment-and-guardrails.md)を参照してください。
