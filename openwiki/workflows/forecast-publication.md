---
type: ワークフロー
title: 人流予報の発行・実測照合・公開配信
description: 日次の人流取得から翌日予報、気象・行事補正、実測照合と当日更新を経て、検証済みの公開用アーカイブを配信するまでの流れを説明する。
tags: [forecasting, publication, pedestrian-counts, weather, reconciliation]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-31T01:09:35.706Z
sources:
  - id: openwiki-source-33bced92c7fb3245a55ed953
    resource: repo://docs/aws-preview.md
  - id: openwiki-source-883a9c8c14d260c50e95a15e
    resource: repo://docs/forecast-flow.md
  - id: openwiki-source-03c1c947edc5b626ac66dede
    resource: repo://infra/cdk/toyama-pulse-api-stack.ts
  - id: openwiki-source-123fffa88a5d2be51503e418
    resource: repo://src/api/daily-archive.ts
  - id: openwiki-source-94b531d59d5e135022d7191b
    resource: repo://src/api/local-forecast.ts
  - id: openwiki-source-7f714c939052c46a5f26fb03
    resource: repo://src/api/refresh.ts
  - id: openwiki-source-039363fd0de3b612733231e6
    resource: repo://src/passages/annual-events.ts
  - id: openwiki-source-ca8c5262c3d8f4ebd12f8344
    resource: repo://src/passages/daily.ts
  - id: openwiki-source-271bc74dcea2aa0d62f1ac94
    resource: repo://src/passages/day-ahead.ts
  - id: openwiki-source-bf9e13a1656c96848eb3cf78
    resource: repo://src/passages/evaluate.ts
  - id: openwiki-source-f2578d7bb8fe3dd4c6dcfb8e
    resource: repo://src/passages/lambda-cycle.ts
  - id: openwiki-source-ed58707e2dc280e0caceeee0
    resource: repo://src/passages/outlook.ts
  - id: openwiki-source-009133307d238189b57980ea
    resource: repo://src/passages/update-today.ts
  - id: openwiki-source-974def039b3ac1fae2a1174d
    resource: repo://src/passages/weather-daily.ts
  - id: openwiki-source-d6db440443884cdd4fbc83cf
    resource: repo://tests/daily.test.ts
  - id: openwiki-source-e4e88293da0e7a254b8f53d2
    resource: repo://tests/forecast-display.test.ts
  - id: openwiki-source-46fe67d1555264a10706549a
    resource: repo://tests/update-today.test.ts
  - id: openwiki-source-313554c720a148c127a176d9
    resource: repo://tools/daily_lambda/app.py
generated: { by: "openwiki/0.11.0", at: "2026-12-31T01:09:35.706Z" }
---

予報の**発行**は、予測した時点の入力と結果を非公開台帳に固定する処理である。**公開**は、台帳と既存の公開ベースから配信用アーカイブを別途組み立て、検証する処理である。実測の後着・訂正があっても、発行済みの予報は上書きしない。

```mermaid
flowchart TD
  A["人流の取得・取得履歴の保存"] --> B["翌日初回版の発行・固定"]
  B --> C["降水版・追加版の発行"]
  A --> D["実測と発行済み予報の照合"]
  B --> D
  C --> D
  A --> E["当日予測・午後版の更新"]
  B --> T["非公開台帳を保存"]
  C --> T
  D --> T
  E --> T
  T --> F["別工程で公開候補を構築・検証"]
  F -->|成功| G["検証済みアーカイブの配信"]
  F -->|失敗| H["公開切り替えなし・発行済み台帳は不変"]
```
日次の取得・発行・照合と、台帳を入力とする公開処理の境界。

## 日次の取得と発行時刻

AWS 東京の CPU Lambda は、01:10・03:10・08:10・12:10・21:10・22:10（JST）に共通の日次処理を起動する。朝は前日までの人流を取り込み照合と当日予測を更新し、正午は午後版、夜は翌日版の未発行分を処理する。これは起動予定であり、実際の発行時刻は台帳に記録される。[運用時刻と失敗時の確認](../../docs/forecast-flow.md#どの値を見るか)

[`dailyTick`](../../src/passages/daily.ts#L29-L104) は公開予定時刻を過ぎた直近3日を取得候補とし、利用可能な版がなく、前回取得から1時間以上が経過したもの（または未取得のもの）を再取得する。取得がレート制限で打ち切られたら `network-paused.json` を残し、後続回は外部取得を止める。保存済みの入力で発行できる場合は処理を続ける。取得中にJSTの日付をまたいだ場合は、対象日をすり替えず処理を中断する。[取得停止時のテスト](../../tests/daily.test.ts#L64-L88)

[Python の Lambda ハンドラー](../../tools/daily_lambda/app.py#L134-L186) が S3 の `forecast/state.zip` を一時領域へ展開し、[Node.js の共通入口](../../src/passages/lambda-cycle.ts#L10-L29) を呼び出す。通常実行は変更があるときだけ取得時の ETag を条件に台帳を保存する。個別工程のエラーが報告されても、保存できた成果を残した上で Lambda を失敗として通知する。スモーク実行の成果は台帳に保存しない。最終対象日を過ぎると新規予報は作らず、3日後までは照合を続ける。

## 翌日予報の固定

[初回版](../../src/passages/day-ahead.ts#L116-L270) は、締切時点で利用できる前日までの28日分を入力に、CPU の Chronos-3 Small で48時間を推論し、後半24時間を翌日分として保存する。実測履歴のない地点は欠測のまま扱い、比較用に前週同時台と過去4週の同曜日平均も記録する。Small の推論に失敗した回は発行せず、次の予定回で再試行する。

`day-ahead/YYYY-MM-DD/gold_forecast.json` には締切・発行時刻、取得版とハッシュ、モデル版、予測値と内容ハッシュが残る。完成したファイルを原子的に確定し、再実行や同時実行でも既存の初回版を置き換えない。[版付きデータ契約](../concepts/versioned-data-contract.md)

### 降水版と追加版

[降水版](../../src/passages/weather-daily.ts#L109-L158) `gold_weather.json` は初回版を参照し、Open-Meteo 経由の JMA MSM の時間降水量を使う。発行日中に取得した予報を対象時台に合わせ、降水値がある05〜23時台を補正する。行事補正を採用する地点・時台では行事を優先し、気象補正とは重ねない。

[追加版](../../src/passages/outlook.ts#L134-L200) `gold_outlook.json` は降水版がある場合に発行する。ECMWF IFS の前日09時初期値と富山アメダスの前日15時の積雪を使い、降水補正済みの枠だけに雪の追加倍率を適用する。雪の条件がなければ倍率は1。BuriKaigi の年次補正は台帳の予定、同会場での前年開催、前年実測に基づく。追加版では告知分類で会場環境か参加形式に明確な差が確認できた場合に限り、年次加算を外す。分類は外部取得を許す夜の追加版未発行分に限り、Python 側が所定の公開告知だけを渡す。分類を利用できなければ従来の年次判定を保つ。[補正の運用仕様](../../docs/forecast-flow.md#翌日版)

降水版と追加版は初回版のハッシュを参照する別の発行記録であり、既存版は残す。追加版は降水版のハッシュも参照する。

### 年次行事補正と地図のイベント表示は別経路

[年次行事補正](../../src/passages/annual-events.ts#L72-L169) は、予報用の `annual-events.json` から、公開日時と取得日時がともに予報の締切以前の告知だけを選ぶ。対象年の開催予定と前年の開催実績がそろい、対象日が中止されていない場合に、同じ締切時点で利用可能な前年の人流取得版から地点・時台別の補正を求める。

[イベント候補の受付・公開](event-intake-and-publication.md) は地図で日程や会場を見せる別工程である。受付原本、地図 API 用の `events/derived/map-events.json`、画面に同梱する静的な `assets/map-events.json` は、いずれも年次行事補正の入力ではない。地図のイベントを更新しても予報の発行や補正の再計算は起きず、08:40 の日次 ZIP 更新も地図のイベント配信を更新しない。[公開するイベントの更新](../../docs/aws-preview.md#公開するイベントの更新)

## 実測との照合

[照合](../../src/passages/evaluate.ts#L102-L150) は実測の公開予定時刻以降に、照合時点で利用可能な取得版を選び、発行済み予報と結び付ける。予報と実測の取得記録から照合IDを作るため、遅着・訂正は新しい照合版に反映され、同じ入力なら既存版を再利用する。予報ファイルは変わらない。[遅着から再照合までのテスト](../../tests/daily.test.ts#L33-L62)

`gold_model_metrics.json` は一致枠数、MAE、WAPE を集計する。モデル間の比較には、品質が `ok` の欠測でない実測と、比較対象の予測がすべて揃う共通枠を使う。翌日版は全24時間と05〜23時台を集計し、午後版は `afternoon_13_23` に分離する。午後版 v2 は当日 Chronos・地点別気象・屋根などの環境の3系列を比較し、再配分を含む旧版は4系列のまま照合する。

## 当日予測と午後版

[当日予測](../../src/passages/update-today.ts#L60-L150) は前日までの28日分を使い、任意のローカル時間別CSVがあれば、締切までに届いた当日の実測も取り込む。日次公開CSVはライブ入力ではなく、前日分が届いても当日実測とは扱わない。前日分も有効な当日実測もなければ待機する。Chronos-3 Small が出したうち、**実際の発行時刻より後に始まる時台**だけを保存する。

入力が同じなら再発行しない。入力が変わった場合は内容ハッシュで識別する新しい版を保存し、`intraday/YYYY-MM-DD/latest.json` だけを更新する。時間別CSVが後で欠落しても前回取り込んだ実測は保持し、推論エラーや矛盾した訂正でも前回の予測を残す。[当日版のテスト](../../tests/update-today.test.ts#L76-L136)

[午後版](../../src/passages/outlook.ts#L251-L301) は正午台に限り、当日 Chronos-3 Small の版をハッシュで固定して、13〜23時台を補正する。富山アメダスの朝の観測と ECMWF IFS の前日21時初期値の午後降水予報を使い、片方だけでも補正できる枠は補正する。両方がない枠は Chronos のままにし、全枠で補正できない場合は発行しない。v2 は駅構内や屋根などの環境で補正の強さを変えるが、旧版の地点間再配分は行わない。`intraday/YYYY-MM-DD/gold_afternoon.json` がなければ既存の当日予測を参照する。[午後版の運用仕様](../../docs/forecast-flow.md#当日午後版)

## 検証を通った候補だけを公開する

東京の一般公開スタック `KanburiPublic` では、`toyama-daily` のバケットを `dailyBucket` に指定し、固定 ZIP の SHA-256 も設定して日次公開更新を有効にする。EventBridge Scheduler は、発行側の08:10の照合とは別に、毎朝08:40（JST）に `RefreshFunction` を起動する。最後の起動予定は2027-01-12の08:40、スケジュールの終了は同日10:00（JST）。停止後も配信済みの版は読める。[一般公開版の運用](../../docs/aws-preview.md#毎朝の人流更新) · [更新関数とスケジュールの定義](../../infra/cdk/toyama-pulse-api-stack.ts#L75-L120)

[公開更新 Lambda](../../src/api/refresh.ts#L14-L39) は非公開の `forecast/state.zip` を読み取り専用で参照し、配信用バケットの固定ベースと現在の `daily/preview.zip` を使う。08:40 の読み取りに間に合わなかった実測や昼の補正は次回の候補に回る。分析 API の `PublicMap` は配信用 ZIP を読むが、発行台帳の権限は持たない。`dailyBucket` を省いてスタックを再配備すると更新関数とスケジュールが外れ、API は固定版に戻る。一方、Amplify の画面だけを再配備しても、予報の発行や `daily/preview.zip` の更新は行われない。[自動更新を維持した再配備](../../docs/aws-preview.md#自動更新を維持した再配備) · [画面だけを更新する](../../docs/aws-preview.md#画面だけを更新する)

1. [候補の構築](../../src/api/daily-archive.ts#L90-L212) は固定ベースのハッシュを確認し、一時領域で台帳を展開する。展示期間内の前日までの人流実測を遅着・訂正も含めて作り直す。
2. 候補 ZIP を読み直し、地点・時台ごとに予報表示の実測と観測テーブルが一致することを確認する。対象最終日の観測と交通時刻表の欠落も検査する。
3. 現在の公開版と比較し、発行済み予報の `primary` や地点別 `latest` の変更、公開済み実測の欠落を拒否する。内容が変わった場合だけ、現在の ETag を `IfMatch` に指定して `daily/preview.zip` を更新する。

検証失敗や競合で更新できなければ、この実行は配信用 ZIP を切り替えない。発行台帳への書き戻しもなく、発行済み予報はそのまま残る。運用上は、発行 Lambda のログ・失敗キューと、公開更新 Lambda の失敗を切り分けて確認する。[AWS 配備と運用ガードレール](../operations/aws-deployment-and-guardrails.md) · [分析データの更新](analytics-refresh.md)

### 配信で「発行版」として扱うもの

[台帳から予報を読み出す処理](../../src/api/local-forecast.ts#L280-L305) は、追加版 → 降水版 → 初回ファイル内の年次行事補正 → 基準モデルの順で `latest` を選ぶ。当日午後版は別系列であり、翌日発行版を置き換えない。公開画面の発行済み CPU 系列には有効な Small・Mini の `latest` のみを採用し、Base の比較値や事後再計算は混ぜない。ラベル付きの Small バックテストを表示する場合も、同日の発行版を優先する。[表示のテスト](../../tests/forecast-display.test.ts#L36-L182) · [地図データの配信](map-data-delivery.md)
