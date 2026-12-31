---
type: ワークフロー
title: 会話リクエストと共有選択状態
description: 入力を端末で解釈し、必要に応じて判定を委譲し、確定済みの選択を地図とブラウザー集計に反映するまでを説明する。古い応答の拒否、追加分析の利用枠、音声とテスト記録のデータ境界も扱う。
tags: [conversation, map-state, decisions, bedrock, quotas]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-31T01:09:35.706Z
sources:
  - id: openwiki-source-90c85ff13a1a30786e3d6661
    resource: repo://apps/web/src/conversation/analysis-sample.ts
  - id: openwiki-source-3ee6ac0dfbc3eeb09fa9b281
    resource: repo://apps/web/src/conversation/assist-compute.ts
  - id: openwiki-source-9f90329d22ee30140e621a23
    resource: repo://apps/web/src/conversation/assist-draft.ts
  - id: openwiki-source-55f84606f2b40069c778623f
    resource: repo://apps/web/src/conversation/AssistInsight.tsx
  - id: openwiki-source-7184e8c71edc2786ff3c4c73
    resource: repo://apps/web/src/conversation/AssistPanel.tsx
  - id: openwiki-source-4d4e6f30f58a8502b3347ffd
    resource: repo://apps/web/src/conversation/conversation.js
  - id: openwiki-source-a841f751abd5b75549c81734
    resource: repo://apps/web/src/conversation/ConversationMap.tsx
  - id: openwiki-source-c04d505bd7504a40534465a1
    resource: repo://apps/web/src/conversation/ConversationPanel.js
  - id: openwiki-source-0ab7d887aa62e12c6ca4ce3e
    resource: repo://apps/web/src/conversation/decision.ts
  - id: openwiki-source-f6c851025be9aaf0b407e0e4
    resource: repo://apps/web/src/conversation/HeaderDate.tsx
  - id: openwiki-source-6c42a1fcbb1dc71b3f543111
    resource: repo://apps/web/src/conversation/read-tools.ts
  - id: openwiki-source-da55ff054d66eb6075b848be
    resource: repo://apps/web/src/conversation/selection-state.ts
  - id: openwiki-source-f6e447af5db5551eb98e219d
    resource: repo://apps/web/src/conversation/shared-read.ts
  - id: openwiki-source-e1b1de3961387edf4239fed0
    resource: repo://apps/web/src/conversation/snapshot.ts
  - id: openwiki-source-ac8f7849929c742be9c33bfb
    resource: repo://apps/web/src/conversation/test-recorder.ts
  - id: openwiki-source-4cc5dc907a26055feb566b7c
    resource: repo://apps/web/src/conversation/use-assist-layout.ts
  - id: openwiki-source-eff4e3032e7573d4b0ab9686
    resource: repo://apps/web/src/conversation/use-voice.ts
  - id: openwiki-source-33bced92c7fb3245a55ed953
    resource: repo://docs/aws-preview.md
  - id: openwiki-source-65e1676c164a4235ca8cbb2e
    resource: repo://src/api/preview-auth.ts
  - id: openwiki-source-0680c8a422153cf8c78288a6
    resource: repo://src/conversation/analysis.ts
  - id: openwiki-source-a1b87b39a8de8d50d2ddd81a
    resource: repo://src/conversation/assist-b.ts
  - id: openwiki-source-dcb602c27c678290f31ea91d
    resource: repo://src/conversation/assist-responses.ts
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
  - id: openwiki-source-7771d568c0885ef0ce47030d
    resource: repo://tests/conversation-assist-chain.test.ts
  - id: openwiki-source-7cde63dc05bd85725858e5f6
    resource: repo://tests/conversation-operations.test.ts
  - id: openwiki-source-712adb3ce082714e32c57251
    resource: repo://tests/conversation-routing.test.ts
  - id: openwiki-source-6d2c821ee78bf10b6b4e27ca
    resource: repo://tests/conversation-state.test.ts
  - id: openwiki-source-ed9beeba1603e434a8bb7fc1
    resource: repo://tools/conversation-eval/assist-b/answerability.md
  - id: openwiki-source-a4fa51bb36da52101e4fb3da
    resource: repo://tools/conversation-eval/assist-b/browser.mjs
  - id: openwiki-source-69ad361c9b16df5f3236b941
    resource: repo://tools/loop/tests/conversation-selection.e2e.mjs
generated: { by: "openwiki/0.11.0", at: "2026-12-31T01:09:35.706Z" }
---

# 会話リクエストと共有選択状態

公開サイトの補助パネルは入力をまずブラウザーで解釈します。モデルは表示するカードや確認項目を選べますが、地図に書き込むことも実測値を決めることもありません。地図を変えるのは、ブラウザーが条件を検証し、必要なデータを読み込んで確定した選択です。[地図データの配信](map-data-delivery.md)も参照してください。

```mermaid
flowchart TD
    Input["文字入力・確定した文字起こし"] --> Local["ローカルルールで下書きを解釈"]
    Local --> Delegate{"通常日のログイン時かつ判定が必要か"}
    Delegate -->|いいえ| Draft["下書きの候補・確認項目"]
    Delegate -->|はい| Decisions["Decisions で画面と条件を判定"]
    Decisions --> Choice["カード・確認項目・任意の回答可否"]
    Choice --> Draft
    Choice -->|設定と判定が許す場合| Responses["Responses で追加分析計画"]
    Responses -->|集計計画| Insight["ブラウザーで実測を集計し別表示"]
    Responses -->|確認・対象外| Notice["確認項目やデータの限界を案内"]
    Responses -->|枠切れ・失敗| Keep["元の判定を残して案内"]
    Draft --> Apply["条件がそろえば確定操作または自動反映"]
    Header["ヘッダーで日付を手動選択"] -->|編集中のカレンダー選択| Draft
    Header -->|表示日の変更| Check
    Header -->|人流データのないイベント日| Events["イベントのみ表示"]
    Apply --> Check["条件・データ・リクエストの鮮度を検証"]
    Check -->|有効| Committed["確定済みの共有選択"]
    Committed --> Result["固定データをブラウザーで集計し地図と結果に表示"]
```

入力の解釈、地図に反映する経路、地図を変更しない追加分析の分岐。確認待ちや不正な条件では選択を確定しません。

## 入力と判定の分担

[ローカルルール](../../apps/web/src/conversation/assist-draft.ts#L116-L172)は発話と現在の選択から日付・地点・時間帯・属性などの候補を作ります。条件が一意な入力、前日比較、イベント期間指定は端末で処理します。入力途中やローカルで無効と判明した条件をそのまま委譲せず、地点や時間などが曖昧で判定が必要な場合は、判定経路を使えるときだけ問い合わせます。公開サイトの補助パネルから `assistB` を使えるのは、パネルを開いているイベント期間外のログイン利用者で、トークン・選択的判定・接続先の条件を満たす場合です。[接続条件](../../apps/web/src/conversation/ConversationPanel.js#L35-L44)・[判定の委譲](../../apps/web/src/conversation/ConversationPanel.js#L1442-L1468)

判定は編集ごとに予約し、300 ms 後に `phase: "submit"` として送ります。次の編集や IME 変換開始では前の判定を中止し、revision が変わった仕事や中止済みの返信は使いません。Decisions に渡すのは入力文・現在のカード種別・複数日表示の有無です。返すのはカード、入力の完成度、確認・表示すべき項目、複数日かどうかです。`VITE_ASSIST_ANSWERABILITY=true` なら同じ呼び出しに9問目を加え、`direct`（標準操作で回答可）、`clarify`（条件確認）、`reasoning`（追加集計・考察が必要）、`unsupported`（対象外）を区別します。8問版と9問版は別の応答契約で、9問目が欠けた応答は採用しません。判定は候補作りに使い、不足条件や矛盾を上書きして確定することはありません。[編集からの判定](../../apps/web/src/conversation/AssistPanel.tsx#L90-L185)・[判定の予約と中止](../../apps/web/src/conversation/use-assist-layout.ts#L12-L55)・[選択肢と応答契約](../../src/conversation/assist-b.ts#L7-L41)

## 下書き・手動選択・確定

下書き、確認待ちの質問、回答固有の条件はパネルに残ります。補助パネルは条件がそろえば「地図に表示」、Enter、候補の選択、または自動反映で確定へ進みます。自動反映の目安は 500 ms（判定を待つ場合は判定予約からの経過を差し引く）です。候補が曖昧・不完全なときや IME 変換中、音声認識中は自動で反映しません。地点未選択で日付や属性だけが決まった場合は、初期画面の2地点を流用せず条件を保留します。[候補の反映](../../apps/web/src/conversation/AssistPanel.tsx#L234-L274)・[入力操作](../../apps/web/src/conversation/AssistPanel.tsx#L370-L402)

日付を選ぶ画面はヘッダーに一つだけあり、編集中のカレンダー選択は下書きの条件に、結果表示中の選択は日付変更につながります。ヘッダーで直接日付を入力した場合は表示日の選択です。人流データがなく公開イベントだけがある日は、集計を確定せずイベントのみの表示に切り替えます。受動的なカレンダー候補を閉じる 4 秒のタイマーは地図への自動反映とは別で、フォーカスやポインターが内側にある間は閉じません。手動でカレンダーを操作すると自動反映を止め、受動候補の自動閉鎖も解除します。[ヘッダー](../../apps/web/src/conversation/HeaderDate.tsx#L28-L83)・[日付入力と選択](../../apps/web/src/conversation/HeaderDate.tsx#L102-L129)・[下書きとの接続](../../apps/web/src/conversation/AssistPanel.tsx#L310-L351)・[イベント表示](event-intake-and-publication.md)

`applyAssist` は実測・予測日、複数日の構成、属性、順位やピークの算出可否を確認します。必要なデータを読み込み、選択と地点を検証した後でだけ新しい revision を地図に渡します。旧会話のプレビューも候補を表示するだけで、送信時に読み込みと検証を経て確定します。どちらの確定処理でも、リクエスト ID・選択の revision・データの版が開始時と一致し、中止されていない応答だけを採用します。中止に従わない取得処理から遅れて応答が来ても、古い選択に戻しません。[確定処理](../../apps/web/src/conversation/ConversationPanel.js#L1366-L1399)・[旧会話の送信](../../apps/web/src/conversation/ConversationPanel.js#L289-L326)・[応答の採用条件](../../apps/web/src/conversation/selection-state.ts#L64-L72)

## 確定後の地図と集計

地図の地点選択は日付・時間枠・属性を保ったまま対象を置き換えます。時刻選択は時間帯の集計や時刻ペアを単一時刻に戻しますが、日付を基準とする比較とは独立です。再生は時刻スロットの境界で確定済みの選択を同期し、選択が変われば revision を進めます。モデルは呼ばず、会話履歴も追加しません。[共有選択](../../apps/web/src/conversation/selection-state.ts#L22-L43)・[地図の再生](../../apps/web/src/conversation/ConversationMap.tsx#L100-L115)

地図の値と補助パネルの結果は、固定したスナップショットと確定済みの条件を使ってブラウザーで求めます。追加取得が別のデータ版なら混ぜずに拒否します（版のないローカル予測は例外）。同じスナップショット・データソースの同一キーについては進行中の読み取りを共有し、最後の読み手が取り消した場合にだけ取得を中断します。[地図の値](../../apps/web/src/conversation/ConversationMap.tsx#L90-L99)・[結果の描画](../../apps/web/src/conversation/AssistPanel.tsx#L526-L546)・[版の照合](../../apps/web/src/conversation/snapshot.ts#L40-L49)・[共有読み取り](../../apps/web/src/conversation/shared-read.ts#L1-L36)

集計の時間枠は JST の両端を含み、途中に欠測があれば合計・平均は欠測になります。指定された二時刻だけの差には中間の欠測は影響しません。基準との比較では「比較先 − 基準」が差で、変化率の分母は基準値です。基準値ゼロでは差だけを表示し、欠測や非有限値ならどちらも出しません。[演算](../../src/conversation/operations.ts#L1-L23)・[演算テスト](../../tests/conversation-operations.test.ts#L21-L49)

見た目の変更と選択条件の変更は別です。旧会話の「表にして」「グラフにして」は既存の系列を再表示するだけで、再集計や判定リクエストは行いません。回帰テストでは地図の時刻・値が維持され、追加の通信も起きないことを確認します。一方、時間枠や属性を変更・解除した場合は、残りの条件を保ったまま地図の値も再集計します。未確定の地点・日付の下書きがある状態で地図の時刻を手動変更し、次のターンが下書きではなく確定済みの条件を引き継ぐケースも検証しています。[表示形式の変更](../../apps/web/src/conversation/ConversationPanel.js#L608-L614)・[選択の E2E テスト](../../tools/loop/tests/conversation-selection.e2e.mjs#L88-L137)

## 任意の追加分析：Responses

配備手順上は追加分析が休止中です。回答可否の判定だけなら Responses を呼ばず、追加分析用の条件も送信しません。再開する場合だけ、Web の `VITE_ASSIST_RESPONSES_ENABLED=true` と API の `ASSIST_RESPONSES_ENABLED=true`、`ASSIST_RESPONSES_MODEL=gpt-6-luna` を使います。モデル名だけを設定しても再開しません。[配備手順](../../docs/aws-preview.md#L64-L71)・[無効時のテスト](../../tests/conversation-assist-chain.test.ts#L139-L148)

通常日の対応クライアントでは、判定が `reasoning`、対応形式での `clarify`、または追加分析への追質問で `direct` のときだけ後段の候補になります。入力途中・対象外は除外します。前段の Decisions には選択中の地点・日付・時間・属性や直前の分析条件を渡さず、後段が有効な場合にだけ Responses に渡します。文中にマスキング対象がある追加分析リクエストは API が拒否します。[呼び出し条件](../../src/conversation/assist-b.ts#L26-L41)・[文脈の送信条件](../../apps/web/src/conversation/use-assist-layout.ts#L27-L36)・[追質問のテスト](../../tests/conversation-assist-chain.test.ts#L123-L137)

Responses は集計方法・短い説明・初期表示形式・件数条件からなる計画を返します。文脈付きで返る `read_passages` の呼び出しはブラウザーに渡す計画であり、モデル側で実測を読む処理ではありません。ブラウザーは計画の操作と件数条件を元の質問や確定条件に照合し、必要な実測日を読み込んで集計します。たとえば2地点の差が最小の時刻を探す場合、両地点の値がそろう時刻だけを比べます。結果は追加分析として表示し、地図の選択には適用しません。[計画の取得と検証](../../src/conversation/assist-responses.ts#L30-L100)・[集計](../../apps/web/src/conversation/assist-compute.ts#L48-L191)・[追加分析の描画](../../apps/web/src/conversation/AssistInsight.tsx#L19-L57)

Responses は個人枠を二重に消費せず、Decisions と別の JST 日次全員枠（100 回）を呼び出し前に確保します。後段の期限は全体の 15 秒以内で最大 8 秒です。本体が中止されていなければ、後段の枠切れ・取得失敗・不正な応答でも判定は HTTP `200` で維持し、`generation.error` に `limit` または `unavailable` を添えます。通常の条件確認では、追加の質問や失敗が返っても選択欄を残します。[別枠と失敗時の合成](../../src/conversation/lambda.ts#L226-L261)・[確認欄の維持](../../apps/web/src/conversation/AssistPanel.tsx#L106-L114)・[連鎖のテスト](../../tests/conversation-assist-chain.test.ts#L35-L57)・[失敗時のテスト](../../tests/conversation-assist-chain.test.ts#L94-L105)

## マイク音声・判定・テスト記録の境界

マイクの音声は `AudioWorklet` から端末内の認識 Worker に渡し、音声データを会話 API に送りません。認識途中の文字列はプレビュー、確定した文字列は手入力と同じ解釈経路に入ります。その文字列は条件によって判定用に送信されるため、「音声が端末内」と「文字列も送らない」は同じではありません。revision が変わったときや画面が非表示になったときは、進行中の認識を中止します。[音声処理](../../apps/web/src/conversation/use-voice.ts#L14-L33)・[マイクから文字列まで](../../apps/web/src/conversation/use-voice.ts#L74-L150)・[入力との接続](../../apps/web/src/conversation/AssistPanel.tsx#L88-L104)

テスト記録は判定とは別経路です。通常日の公開版ログイン利用者で `VITE_CONVERSATION_TRACE=true` の場合に、停止を選んでいなければパネルから記録を始め、実際に記録する項目が生じた時点で `POST /test-log` のセッションを開きます。マスキングした質問・表示した回答、前後の選択、経路や結果などを送ります。停止や保存失敗は記録だけに影響し、地図操作を止めません。[記録の送信とキュー](../../apps/web/src/conversation/test-recorder.ts#L11-L96)・[有効化と停止](../../apps/web/src/conversation/test-recorder.ts#L98-L133)・[確定結果と判定の記録](../../apps/web/src/conversation/ConversationPanel.js#L1442-L1468)

## 旧会話経路と固定評価

旧会話経路では、ブラウザーが現在の選択 `base`、発話由来の `candidate`、必要な操作と根拠の文字範囲を組み立てます。条件ごとの `KEEP`（維持）、`SET`（既知の候補 ID を指定）、`CLEAR`（解除）、`UNKNOWN`（未確定）を区別し、今回または確認中の直前の発話を根拠にします。セッション全体は端末に残し、通常ターンは現発話と選択を優先しつつ 16 KiB に収まる新しい質問を送ります。`dispatch` は直近8件の状態・結果の要約、`directSpans` は最大3件の発話を使います。[ターンの組み立て](../../apps/web/src/conversation/decision.ts#L306-L323)・[ターン契約](../../src/conversation/contract.ts#L6-L28)・[条件選択と根拠](../../src/conversation/condition-decision.ts#L17-L70)

この経路の選択的ルーティングでは、端末で確定する読み取りは端末に残し、履歴参照を `dispatch`、誤読のおそれがある語句の抽出を `directSpans` に振り分けます。`dispatch` の選択肢は `execute`・`restore`・`reuse`・`interpret`・`analyze`・`clarify` で、履歴解釈は地点・日付・時刻・属性の履歴インデックスに制限されます。比較候補は現地点と別の単一地点で、日付・属性・指標・時間枠が一致する実測の履歴だけです。Decisions が `none` を選んだ場合、Bedrock がその候補内の単一地点を指せなければ聞き返します。復元時は同じスナップショットの履歴と明示条件、日付・時間・属性の利用可否を検査し、一部だけを復元しません。`directSpans` は原文と辞書の候補で検証し直し、不正な選択や候補・本文の制約超過では `ask: true` になります。[振り分けと抽出](../../apps/web/src/conversation/decision.ts#L116-L304)・[dispatch](../../src/conversation/dispatch.ts#L4-L64)・[復元](../../apps/web/src/conversation/conversation.js#L881-L952)・[直接解釈](../../src/conversation/direct-request.ts#L7-L49)

条件不足は聞き返します。旧経路で Decisions の信頼度が閾値以下・未提示、または選択と発話の根拠が衝突する場合は、レビューを有効にしているときだけ Bedrock に該当項目を確認させ、未解決なら聞き返します。レビューは既定では無効です。条件候補を使わない送信にも Bedrock が提示済みの選択肢だけを解決する分岐がありますが、失敗や中止を別のモデルでやり直しません。ブラウザーは応答スキーマを検査し、手元の条件から操作を再導出して、想定外のツールや操作を拒否します。[旧ルーター](../../src/conversation/router.ts#L34-L222)・[ブラウザーの検証](../../apps/web/src/conversation/decision.ts#L348-L446)

旧経路の `analysisOnly` は送信時の説明・おすすめを委譲する仕組みで、Responses の追加分析とは別です。Bedrock の応答は想定したツールと操作に一致する必要があり、実測値や生成した説明文を返す経路ではありません。Strands Harness の試行には地図と同じ版・地点・条件から作った合成の限定サンプルだけを使い、固定応答と承認済み Bedrock 試行で同じ検証を通します。組み込みツールやセッションは無効で、最大3ターン・10読み取りに制限し、目的ごとに前週・普段・時刻別・周辺状況から許可した読み取りだけを使います。計画は版・読み取り参照・着目点に限り、ブラウザーも根拠を検証します。雨や催しは追加確認の着目点で、原因の断定ではありません。[分析の委譲](../../apps/web/src/conversation/decision.ts#L329-L347)・[合成サンプル](../../apps/web/src/conversation/analysis-sample.ts#L7-L42)・[Harness](../../src/conversation/harness.mts#L53-L106)・[分析計画の検証](../../src/conversation/analysis.ts#L26-L97)

ローカルの HTTP ハンドラーは同一 Origin のループバック JSON `POST` を受け、モデルを渡さなければ固定応答を使います。対象の合成サンプルには固定 Harness を使えます。公開経路はこのサンプルを受け付けず、`STRANDS_ANALYSIS=fixed` は公開モードではない Lambda の試行設定です。また、補助パネルの固定評価はオフラインの Chromium で時計と応答を制御し、反映・遅延応答・エラー時の画面を検証します。配備設定やモデルの正答率の測定とは別です。[ローカルハンドラー](../../src/conversation/router.ts#L226-L251)・[Lambda の試行設定](../../src/conversation/lambda.ts#L200-L211)・[固定評価](../../tools/conversation-eval/assist-b/browser.mjs#L4-L27)

## 利用枠と失敗時の扱い

イベント向け `POST /event/conversation` は設定済み Origin と開催期間を確認します。`POST /conversation` はプレビューアクセスを検査し、開催中は認証済みのリクエストもゲストと同じイベント全体の枠を使います。イベント外の公開経路は認証済みの送信を扱います。JST の公開日次枠ではユーザーあたり原則30回で、ユーザー枠と最初のプロバイダー枠は DynamoDB の同一トランザクションで予約します。管理者による免除はユーザー枠にのみ適用します。Decisions は1,000、Bedrock は200が上限です。Harness の実行枠は日次ユーザーあたり3、イベント全体で100で、個々の読み取りではなくループ全体を1回として数えます。[枠の予約](../../src/conversation/lambda.ts#L23-L147)・[経路と分析実行枠](../../src/conversation/lambda.ts#L151-L291)・[分析上限](../../src/conversation/analysis.ts#L5-L5)

サーバーの会話処理期限は旧ターンの `preview` が4秒、その他の会話リクエストは15秒です。`assistB` は画面上では下書きへの判定でも API 上は `submit` なので15秒側です。[Lambda の期限](../../src/conversation/lambda.ts#L195-L211)・[ローカルの期限](../../src/conversation/router.ts#L236-L250)

| 状態 | 扱い |
| --- | --- |
| `400` / `413` | 不正な入力は `400`。本文サイズ超過は Lambda ハンドラーで `400`、ローカルと公開 HTTP ラッパーで `413`。 |
| `401` / `403` | 認証・アクセス条件を満たさない。チーム・公開版クライアントは `401` を認証失効として通知する。 |
| `410` | イベント・試行の期間終了、または Decisions・Bedrock 枠の上限。画面では条件から地図を操作できることを案内する。 |
| `429` | `DAILY_USER_LIMIT`、`AGENT_DAILY_LIMIT`、`AGENT_EVENT_LIMIT` を区別する。分析枠に達しても通常の質問や地図操作は使える。 |
| `503` / タイムアウト | 処理失敗または利用不可。応答を地図に反映せず、期限超過や失敗を案内する。 |

振り分けだけを問い合わせる旧 `dispatch` は認証・アクセス・上限のエラーを伝播します。それ以外の非成功応答や不正な応答、キャンセル以外の通信失敗は振り分け未確定として扱えます。[Lambda のエラー変換](../../src/conversation/lambda.ts#L314-L324)・[公開 HTTP ラッパー](../../src/conversation/web-server.ts#L93-L115)・[ブラウザーの応答処理](../../apps/web/src/conversation/decision.ts#L101-L155)・[画面のエラー表示](../../apps/web/src/conversation/ConversationPanel.js#L185-L245)

実行・確認手順は[ローカルと AWS の検証](../operations/local-and-aws-validation.md)、配備と停止の設定は [AWS デプロイとガードレール](../operations/aws-deployment-and-guardrails.md)を参照してください。
