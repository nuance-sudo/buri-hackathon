---
type: ワークフロー
title: 分析データの具体化と現行版への昇格
description: 予測の取得台帳とハッシュ固定の入力マニフェストから日次の実データを正規化し、カバレッジと Athena の全表照合を通過した版だけを条件付きで現行版に切り替える手順。
tags: [analytics, materialization, athena, glue, versioning, aws]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T00:06:47.290Z
sources:
  - id: openwiki-source-9c5cd2de04cc974251171867
    resource: repo://infra/cdk/analytics-daily.ts
  - id: openwiki-source-e0698ba09ee9f976e40b0718
    resource: repo://infra/cdk/analytics.ts
  - id: openwiki-source-6ac787a60da2c00c69ce897e
    resource: repo://src/adapters/delivery-repository.ts
  - id: openwiki-source-89901229b49e976d33f98a74
    resource: repo://src/analytics/athena.ts
  - id: openwiki-source-a50c040d0a4d4f94af8600ae
    resource: repo://src/analytics/build.ts
  - id: openwiki-source-c33bf684618dd8e00f1e7a72
    resource: repo://src/analytics/catalog.ts
  - id: openwiki-source-fe2770121ebc0e95d7ca9bd3
    resource: repo://src/analytics/daily-input.ts
  - id: openwiki-source-ac0a0c0b82d61cf7b2fa58fc
    resource: repo://src/analytics/daily.ts
  - id: openwiki-source-24a0aab7f891e04e8d04343a
    resource: repo://src/analytics/lambda.ts
  - id: openwiki-source-a8e0e9cdaf96d10d6ab2180c
    resource: repo://src/analytics/publish.ts
  - id: openwiki-source-a8efea2098e8c7b5f65624a4
    resource: repo://src/analytics/real-input.ts
  - id: openwiki-source-bdc43083de4386b5a1754c27
    resource: repo://src/analytics/run.ts
  - id: openwiki-source-2b1daa75db30e1fed2dddf7c
    resource: repo://src/analytics/store.ts
  - id: openwiki-source-704520d47b00f3e432b34645
    resource: repo://src/passages/receipts.ts
  - id: openwiki-source-0512c77fb7bffefc985637ff
    resource: repo://tests/analytics-athena.test.ts
  - id: openwiki-source-45c7c07b6e2f6eb5058a7381
    resource: repo://tests/analytics-daily-input.test.ts
  - id: openwiki-source-98fd8878a0accec7376dab2c
    resource: repo://tests/analytics-real-input.test.ts
generated: { by: "openwiki/0.11.0", at: "2026-12-27T00:06:47.290Z" }
---

# 分析データの具体化と現行版への昇格

日次分析は予測・地図の再公開ではない。予測バケットの `forecast/state.zip` を読み取り専用で参照し、別の分析バケットで版を作って `snapshots/current.json` を切り替える。日次 Lambda に予測バケットへの書き込み権限はないため、分析の拒否や失敗は予測・地図の公開物や配信を変更しない。[予測の公開](forecast-publication.md) と [AWS の配備とガードレール](../operations/aws-deployment-and-guardrails.md) も参照。

## 日次実行と昇格のゲート

```mermaid
flowchart TD
    Schedule["EventBridge Scheduler"] --> Daily["日次分析 Lambda"]
    Forecast["予測・地図の公開系"] --> Delivery["予測・地図の配信"]
    Forecast -- 台帳の読み取りのみ --> Daily
    Daily --> Inputs["既存の検証済み版と固定入力を確認・正規化"]
    Inputs -- 失敗 --> SafeLog["Lambda は詳細を伏せて失敗を通知"]
    Inputs --> Coverage{"カバレッジを満たすか"}
    Coverage -- いいえ --> Refuse["更新拒否・現行版は上書きしない"]
    Refuse --> SafeLog
    Coverage -- はい --> Replay{"入力 fingerprint が現行版と同じか"}
    Replay -- はい --> Recheck["マニフェスト・版・ETag を再確認"]
    Recheck -- 一致 --> Unchanged["unchanged・クエリも書き換えもなし"]
    Recheck -- 不一致 --> SafeLog
    Replay -- いいえ --> Build["版付きバンドルを作成"]
    Build --> Athena["Glue 登録と Athena CTAS"]
    Athena --> Compare{"12 表が参照表と一致するか"}
    Athena -- 失敗 --> Attempt["対象確認後の実行詳細は非公開の試行記録へ"]
    Compare -- いいえ --> Attempt
    Compare -- はい --> Verified["検証記録と版のポインタを保存"]
    Verified --> Promote{"ETag 条件付きで current を置換できるか"}
    Promote -- はい --> Published["新しい分析現行版"]
    Promote -- いいえ --> Attempt
    Attempt --> SafeLog
```

日次分析の更新ゲート。同一入力の再実行とカバレッジ拒否では現行ポインタを書き換えず、分析側から予測・地図の配信への書き戻し経路はない。

[日次スタック](../../infra/cdk/analytics-daily.ts) は東京リージョン `ap-northeast-1` の既存バケットを参照し、ストレージを新設しない。スケジュールは `Asia/Tokyo` の `cron(10 9 * * ? *)` で、既定では無効。終了時刻は `2027-01-12T01:00:00.000Z` として定義されている。Lambda の上限は 600 秒で、Scheduler と Lambda の非同期再試行はいずれも無効。スケジュール時刻が渡る場合、[日次処理](../../src/analytics/daily.ts) は未来、30 分超の遅延、対象終端日の異なるイベントを拒否する。有効化の前に初回版を構築・検証し、現行版にしておく。

[分析基盤スタック](../../infra/cdk/analytics.ts) は非公開・暗号化された分析バケットと Athena workgroup を用意する。また、別スケジュールの [取得 Lambda](../../src/analytics/lambda.ts) は分析バケットに取得台帳を蓄積する。この取得ジョブと日次具体化を混同しない。上図の日次処理が歩行者入力として読むのは、分析バケットの取得台帳ではなく予測側の ZIP である。

## 台帳の固定と正規化

- `forecast/state.zip` は ETag・VersionId・最終更新時刻のある単一の S3 オブジェクトとして読む。圧縮状態は 64 MiB まで。ZIP からは `bronze/receipts/` と `bronze/originals/` の所定のファイルだけを取り出し、危険なパス、対象ファイルの重複、展開対象の合計 128 MiB 超を拒否する。入力の取得締切 `asOfJst` は ZIP の最終更新秒の末尾で、候補の終端日や締切を現行版より後退させない。
- `INPUT_SHA256` で `daily-input/<sha>.json` を指定し、内容の SHA-256 を照合する。地点、暦、気象、GTFS、イベントの宣言だけを引き継ぎ、旧ローカルパスや旧締切は使わない。各原本は `bronze/originals/<sha>.<ext>` から読み、個別にハッシュを確認する。

[実入力ローダー](../../src/analytics/real-input.ts) は `toyama-analytics-input-v1` を読み、台帳の更新や外部ソースへの再取得は行わない。実データでは合成データを混ぜず、原本ごとのハッシュ・分類・取得時刻・出典 URL・ライセンス・出典表記を検査する。対象全日を含む暦と所定の GTFS メンバーを検査し、歩行者・気象・交通・イベントを出典付きの Silver 行へ正規化する。

歩行者は締切時点の有効な取得版を選ぶ。遅着や訂正は反映できるが、締切だけの更新や、有効な選択を変えない再取得では fingerprint は変わらない。欠測と観測値ゼロは区別する。日次マニフェストには気象・GTFS・イベントの宣言が必須だが、汎用ローダーでは未供給を `input_not_supplied` と記録できる。対象日を覆う GTFS がなければ `no_valid_feed`、イベントの一覧が網羅的でないことは `catalog_not_exhaustive` と記録する。[入力ソースと静的特徴量](../integrations/data-sources-and-static-features.md) も参照。

## カバレッジ拒否と再実行

[日次のカバレッジ判定](../../src/analytics/daily-input.ts) は JST の前日（上限 `2027-01-09`）を終端とする両端を含む 11 日間と、カメラ `01`–`27` の全組み合わせを要求する。`not_found` と `missing_metric` は明示的な欠測として取得完了に数えるが、未取得や HTTP・通信・CSV のエラーは通さない。終端日は少なくとも 1 台の最新状態が `available` であり、現行版と重複する期間で一度選択された観測を失ってはならない。観測を保持したままの訂正は許容する。

カバレッジ通過後、同一 `inputFingerprint` なら現行版のマニフェストのダイジェスト、スナップショットの読み込み、current の ETag を再確認し、`unchanged` で終了する。Athena クエリもポインタ変更も行わない。

## Athena/Glue の検証と公開

入力が変わった場合、日次処理は対象終端日とリクエスト ID から版を作る。[バンドルの構築](../../src/analytics/build.ts) では Bronze の原本をコピー前後にハッシュで照合し、取得記録と入力レポートを保存する。DuckDB で書き出した Silver Parquet を使って Gold の参照表を作り、Athena CTAS の出力先と衝突しないよう `gold-reference/<version>/` に置く。版には登録プラン、SQL、ファイルハッシュ、入力 fingerprint、表ごとのカバレッジも残す。

[Athena 実行](../../src/analytics/run.ts) は実 AWS では入力 fingerprint と入力情報を持つ実データのバンドルだけを受け付け、プランや Parquet のハッシュを検査する。書き込み前に STS アカウント、東京リージョンのバケット、S3 の全 4 種のパブリックアクセスブロック、Athena engine 3、有効な workgroup とスキャン上限を確認する。CTAS の版別出力先を使うため、workgroup による結果設定の強制や managed query results は許容しない。

入力準備開始時の current ETag が一致したら、版専用の Glue database を新規作成し、不変オブジェクトをアップロードして Silver テーブルを登録する。既存の database や検証記録のない Gold 出力は上書きしない。CTAS の後、12 表すべてについて、ページをまたいで列名・順序・型と全行の値・行数を参照表と照合する。既定の予算は 1 クエリ 100,000,000 bytes、合計 1,600,000,000 bytes、最大 16 クエリ（Athena の費用見積単価は USD 5/TB）。

全表の照合成功後に `runs/<version>/athena-verified.json` を保存する。[公開処理](../../src/analytics/publish.ts) は `runs/<version>/pointer.json` に版のポインタと検証済みマニフェストのハッシュを保存し、版を読み込めることを確認してから、最後に `snapshots/current.json` を ETag 条件付きで置換する。原子的なのはポインタの切り替えであり、競合や途中失敗で候補の成果物が残ることはある。

## 失敗時の確認と明示的な再有効化

台帳取得以降の例外は `Daily analytics failed` として返す。Lambda の失敗ログはリクエスト ID、処理段階、例外名、およびカバレッジ拒否時の限定された理由だけを記録する。対象 AWS 環境の確認後に発生した Athena 実行の詳細は `runs/<version>/athena-attempts/<attemptId>.json` に保存を試みる。入力準備中の失敗に Athena の試行記録ができるわけではない。日次処理は一時ディレクトリを終了時に削除する。試行記録の保存はポインタ更新の後にも行われるので、失敗通知だけで昇格の有無を判断せず current を確認する。

- **照合に失敗した場合:** 候補の検証記録は作られず、現行版は切り替わらない。部分的な CTAS 出力や database は調査用に残り得るため、新しい版でやり直す。
- **照合済みだが昇格できなかった場合:** 検証記録は残る。すでに検証済みの非現行バンドルを通常実行しても `verified_inactive` となり、暗黙の昇格やロールバックはしない。
- **旧版へのロールバック、または照合済み候補の復旧:** `activateVerified` は対象と検証記録の整合、利用者が観測した ETag（初回は未作成条件）、版のマニフェストと配信用スナップショットを確認する。実 AWS では対象版の Athena 全 12 表を再照合してから、同じ条件付き置換を行う。切り替えごとに `activationId` を変え、A → B → A と戻しても古い ETag が再び有効にならないようにする。[版付きデータ契約](../concepts/versioned-data-contract.md) も参照。

変更時は [日次入力テスト](../../tests/analytics-daily-input.test.ts) のハッシュ固定・カバレッジ拒否、[実入力テスト](../../tests/analytics-real-input.test.ts) の締切・欠測・訂正、[Athena テスト](../../tests/analytics-athena.test.ts) の複数ページ照合・競合・再有効化を確認する。スキーマや SQL を変えるときは DuckDB 参照表、Glue 登録、Athena CTAS、再有効化時の照合を一緒に見直す。
