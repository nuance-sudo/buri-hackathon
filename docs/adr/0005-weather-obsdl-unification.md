# ADR 0005 気象庁の実測データを obsdl に統一

> 2026-12-11 [ADR 0008](0008-aws-hackathon.md) で更新。公式 obsdl CSV を使う決定は継続します。コンテストと実 Fabric 配備を対象から外し、下記の配備確認を AWS 向けに更新しました。

2026-12-07 採用。Zenn Microsoft Fabric コンテストの「使えるデータ」では、スクレイピングで収集したデータの利用を禁止しています。気象庁の HTML 時別表（`etrn`）から抽出した実測値をコンテスト成果物から除外し、富山地方気象台（47607）の実測値は気象庁が配布する obsdl の公式 CSV だけを使います。 [Issue #39](https://github.com/nuance-sudo/buri-hackathon/issues/39) · [Zenn コンテスト規約](https://zenn.dev/contests/microsoft-fabric-2026) · [気象庁 過去の気象データ・ダウンロード](https://www.data.jma.go.jp/risk/obsdl/)

## 代替を確認した範囲

比較した 8 日は 2025-03-16・03-23、2026-06-06・06-13・09-19・09-20・09-26・09-27 です。各 24 時間について気温、降水量、日照時間、降雪、積雪、相対湿度、風向、風速、天気の 9 項目、計 1,728 セルを照合し、代替不可は 0 件でした。表記差は日出前・日没後の日照 82 セルだけで、`etrn` の空欄に対し、obsdl は値 `0`・現象なし情報 `1`・品質 `8`（正常）でした。比較表の合計値は一致し、日照の有効枠数は日中の観測枠で数えます。分析期間の端点 2024-04-01 と 2026-12-04 も obsdl で各 24 行を確認しました。 [日別原本と取得証跡](../../data/samples/toyama-events-weather/README.md) · [イベント比較と正午の照合](../events-weather-data.md)

## 取り込みとデータ契約

- Bronze の主気象入力は `format: "obsdl"` とし、それ以外は Bronze 書き込み前に拒否します。原本は CP932・CRLF、指定した日の取得台帳と SHA-256 を保存します。補助気象は既定で取得を無効にし、有効にした場合は未検証の別ソースとして扱います。 [Fabric 取り込み手順](../fabric-pipeline.md)
- 計測要素と品質情報の 2 行ヘッダーに加え、風向などのサブ項目が入る 3 行ヘッダーに対応します。Python ETL と TypeScript Adapter は、対象指標の列だけから値・現象なし情報・品質情報・均質番号を読み取ります。
- Silver `fact_weather_hourly` の指標は気温 `air_temperature_c`、降水量 `precipitation_mm`、日照時間 `sunshine_hours`、降雪 `snowfall_cm`、積雪 `snow_depth_cm` です。降雪は cm 単位で現象なし情報を保持し、前 1 時間の積算を区間の開始時に割り当てます。スキーマ v1.0.0 の列・自然主キー・型はそのまま使います。 [気象のデータ契約](../data-contract.md)

## 影響範囲と隔離

| 対象 | 確認結果と扱い |
| --- | --- |
| Git 追跡ファイル | 抽出 CSV と取得証跡 8 件を公式原本・台帳に置換し、Markdown・オフライン HTML の比較を原本から再集計しました。旧リーダーを廃止し、Stage 1 の匿名合成入力も obsdl へ移しました。 |
| 地図プロトタイプ | `calendar-weather` と `calendar-weather-overview` の 339 日分は obsdl の原本と照合し、埋め込みは維持しました。未使用の地点別リンクを削除し、表示上の気象出典を obsdl に統一しました。 |
| Git 管理外の試行 | 下記のローカル成果物を提出・配信候補から除外します。隔離・削除はオーケストレーターが担当します。 |
| 実 AWS S3・実 Microsoft Fabric | #14 の実環境統合は未着手で、本件では配備していません。過去の手動配備の有無は未確認です。実環境を公開対象にする前に、下記の手順で確認・差し替えます。 |
| Git の過去履歴 | PR #21 など、旧抽出・旧派生物を含む過去のコミット、アーカイブや既存クローンには元データが残り得ます。公開・提出には差し替え後のツリーから作成した成果物を使います。履歴書換やリモートの削除は別途承認が必要で、本件では実施していません。 |

### ローカルで隔離・削除する候補

- `.artifacts/issue-6/` の旧比較データ、調査スクリプト、取得記録、旧レポート・地図の画像。
- `.artifacts/real-2026-trial/` の旧入力 `input/jma_etrn_20260606.csv`、イベントマスタ、取得設定、派生した `python/`（Bronze・台帳を含む）、`fabric/`。
- `.artifacts/real-2026-full/` の `input/jma_etrn_2026_5days.csv` と旧出典付きのイベントマスタ、`python/` のイベント原本・台帳、`fabric/`・`fabric-v2/` の旧取得台帳、`ndjson/` など過去の派生出力。新規生成時は出典を確認した `input/weather_obsdl/` の公式原本と新しいマスタを使います。
- `.artifacts/map-prototype-events-2026/`、`.artifacts/map-prototype-weather/`、`.artifacts/map-prototype-weather-icons/` の旧リンク・旧比較を含む検証入力、スクリプト、ログ、画像。旧合成パーサーを使った `.artifacts/issue8-check/` と `.artifacts/issue8-dev/` の出力も現行の配信候補から外し、最新の fixture から生成します。

### 手動配備の確認と差し替え

1. #14 の接続先が決まったら、AWS の対象アカウント・リージョン・CDK スタックとバケットを特定します。S3 で Bronze 原本・取得台帳、Silver/Gold の版、エクスポートマニフェスト・Parquet を確認し、旧入力形式・旧取得 URL・対象ファイルの SHA-256 で派生版までたどります。
2. S3 では `snapshots/current.json` が参照する版、配信マニフェストの出典・行数・SHA-256、オブジェクトの旧バージョンを確認します。由来を確認できない既存版と旧抽出を含む版は公開・配信候補から隔離します。
3. obsdl 原本と更新済みマスタから新しい版の Bronze・Silver・Gold を構築し、Parquet、配信 JSON を再生成します。取得台帳、品質、パリティ、各ファイルの SHA-256 を確認した後に新しい版を配置し、最後に `snapshots/current.json` を切り替えます。API の `/health` と気象・イベント結果で新しい版を確認します。旧版の完全削除は履歴と保持要件の確認後に別途承認を得ます。 [実環境統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14) · [S3 版付き配信](0004-analytics-api-and-s3-snapshot.md)

## 実測データの引き渡し

#30 は富山 47607 の時別実測を `format: "obsdl"` 固定で取り込みます。手動取得では公式 CSV を保管します。直接取得では `POST /risk/obsdl/show/table` に取得証跡の `form` を使います。主な指定は `stationNumList=["s47607"]`、`aggrgPeriod=9`（時別）、`elementNumList` に対象要素、`ymdList` に期間、`downloadFlag=true`、`csvFlag=1`・`rmkFlag=1`・`disconnectFlag=1`（数値、品質・現象なし情報、均質番号を保持）です。リクエストは直列・既定 2 秒間隔とし、原本を版・ハッシュ付きでキャッシュします。公開時の出典は「気象庁ホームページ」とし、公共データ利用規約第 1.0 版に基づいて参照 URL と加工の有無を示します。 [#30 気象実測・予報](https://github.com/nuance-sudo/buri-hackathon/issues/30) · [取得証跡](../../data/samples/toyama-events-weather/events_master.json) · [気象庁利用規約](https://www.jma.go.jp/jma/kishou/info/coment.html)

#26 の特徴量は JST の時間枠と品質を守り、予測時点で取得済みの版を使います。予報は発行・取得・対象時刻を持つ別データとして #30 から受け渡し、#27 のモデル比較と #28 の 日次運用では実測を予報の代用にせず、対象時刻の実測照合に使います。実測で行う過去の再現実験は別に記録します。 [#26 特徴量](https://github.com/nuance-sudo/buri-hackathon/issues/26) · [#27 モデル](https://github.com/nuance-sudo/buri-hackathon/issues/27) · [#28 日次運用](https://github.com/nuance-sudo/buri-hackathon/issues/28)
