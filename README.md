# TOYAMA PULSE

**人の動きから、街を読み解く。**

TOYAMA PULSE は、富山市中心市街地（富山駅〜総曲輪・西町の約 2 km 四方）の人流・路面電車・気象・イベントを統合する都市分析プラットフォームです。2.5D インタラクティブ地図と AI エージェントを使って、時間帯や場所による街の活動の違いを読み解きます。

2027 年 1 月 9 日の [BuriKaigi 2027 ハッカソン](https://toyama-eng.connpass.com/event/414926/) で、富山駅と総曲輪の人流や電車の予定本数を来場者が比較できる展示を目指します。

[開発ロードマップのプレビュー](docs/images/roadmap.png) で展示までの日程を確認できます。[操作できる HTML](docs/roadmap.html) をダウンロードしてブラウザで開くと、6 フェーズの作業と関連 Issue、完了の目安を確認できます。

## できること

PULSE と TRAM はローカルと東京のチーム限定プレビューで利用できます。FORECAST は AWS で日次予測を運用中です。地図で予測・実測・差分を切り替えて確認できます。RIPPLE と都市分析 AI エージェントは開発予定です。

以下は、2026 年 12 月 4 日のデータを[ローカルの地図](docs/loop-harness.md#富山-27-地点をローカルで確認する)で表示したスクリーンショットです。時刻は日本時間です。

<details>
<summary>画面に使用したデータと地図の出典</summary>

人流は[富山市 AI カメラ人流データ](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html)、運行予定は[富山地方鉄道の市内電車 GTFS](data/reference/README.md#富山市内電車の路線形状)、天気は[気象庁ホームページ](https://www.data.jma.go.jp/risk/obsdl/)の観測値を加工して使用しています。背景は[国土地理院のシームレス空中写真](https://maps.gsi.go.jp/development/ichiran.html)を調光し、[観測地点の参照座標](data/reference/README.md)には [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) のデータも使用しています。

</details>

### PULSE — 人流の鼓動を可視化

![PULSE の 2.5D 地図に重ねた地点別の通行量と、富山駅・総曲輪の時間帯別グラフ](docs/images/pulse.png)

17 時台の延べ通過数は、駅エリアで 7,356、総曲輪エリアで 3,851 でした。画面下部のグラフで、朝と夕方のピークを見比べられます。

富山市 AI カメラ 27 地点の 1 時間ごとの観測通行量を、地点・時間帯・曜日・天候別に比較します。MapLibre GL JS の地図は真上からの 2D と斜めからの 2.5D を切り替えられます。初期表示は数値付きのパルス波紋で、分布や地点ごとの差を見たいときはヒートマップ・差分ピン・3D 柱に切り替えます。凡例と地図上の表示で、計測値の `0` と未計測の `null` を区別します。

時間スライダーは、駅エリアと総曲輪エリアの人流、電車の予定本数を 1 日分のミニグラフに表示し、選択時刻の値をライブ計器に示します。スライダーを動かしながら、両エリアで通行量が多くなる時間帯や、その時間帯に電車が何本予定されているかを同じ画面で確認できます。

### TRAM — 路面電車と街のつながり

![TRAM の系統別に色分けした路線図と、桜橋電停の発車予定を示す吹き出し](docs/images/tram.png)

8 時台の発車予定は富山駅で 31 本、桜橋で 23 本です。電停を選ぶと、停車する系統や最寄りの人流観測地点までの直線距離も表示します。

富山地方鉄道の市内電車 GTFS（39 電停）は、選択した日に有効なダイヤ版を使います。複数の系統が通る軌道は、重複のない区間にまとめて表示します。予定運行本数（本/時）に応じて線の色・太さ・発光が変わる「ダイヤ密度グロー」で区間ごとの本数を見比べられます。予定が 0 本の区間は発光しない点線で表示し、系統別の色分けにも切り替えられます。

主要電停の本数とミニバーを人流レイヤーと見比べると、観測通行量の多い地点の近くに、どの電停があり、何本の運行が予定されているかを確認できます。観測地点と電停の位置関係は、参照座標から計算した直線距離と、その距離を 80 m/分で換算した徒歩目安で示します。「電車アクセス」タブで距離順位と 250 m・500 m の直線距離圏を確認できます。徒歩目安と直線距離圏は、実際の道路経路や所要時間とは区別します。平日・土日祝の人流平均では、参照日を明記して基準日の GTFS 予定ダイヤを表示します。

### FORECAST — 翌日の人流を予測

![FORECAST で駅前エリア全体を選択。地図には 17 時台の地点別の予測差、下のグラフには駅前 13 地点の予測と実測を表示](docs/images/forecast-backtest.png)

地図上部で「駅前エリア」か「総曲輪エリア」を選ぶと、下のグラフでエリア全体の予測（破線）と実測（実線）を比較できます。隣のリストや地図から観測地点を選ぶと、その地点のグラフに切り替わります。全地点の日別精度は「精度・出典」から確認できます。

画面は 12 月 4 日の **過去検証** です。17 時台の駅前エリアでは、13 地点の延べ通過人数が予測 6,357 人、実測 7,356 人でした。予測には 12 月 2 日までの 28 日分の人流と Chronos-3 Small を使い、気象・行事の補正は加えていません。

**Chronos-3 Small** を東京の AWS Lambda の CPU で動かし、富山市の AI カメラ 27 地点を対象に翌日 24 時間の通行量を予測します。毎晩 21 時 10 分に処理を開始する設定で、雨・雪・前年の行事実績を反映した予測も保存します。BuriKaigi の翌日追加版に限り、公開告知の分類に OpenAI Decisions API を使います。当日は前日分の実測を取り込み、午後の予測には朝の天気と降水予報も使います。 [発行・照合の手順](docs/forecast-daily.md) · [AWS の実行時刻と構成](docs/forecast-flow.md) · [告知分類](docs/forecast-decider.md#日次運用の告知分類) · [#28](https://github.com/nuance-sudo/buri-hackathon/issues/28)

2026 年 12 月 14 日の前日発行版は Mini のまま保持しています。15 日分は東京の CPU Lambda で単発試験を行いました。Small は **53.8 秒**、最大 **1,864 MB**（設定は 600 秒、3,008 MB）、Mini は 19.3 秒、最大 1,198 MB でした。試験では外部取得と台帳への書き込みを省いており、15 日分の定刻発行は台帳での確認が残っています。

過去データによる 33 日・26 地点の比較では、1 地点・1 時間あたりの平均絶対誤差（MAE）が Mini の 64.04 人から Small の 62.68 人に下がり、26 地点中 20 地点で改善しました。Base は 62.03 人でした。日次運用では GPU の確保を待たずに発行できる Small を選びました。前週同時刻・直近 4 週の同曜日同時刻平均と、実測がそろった同じ枠で比較します。気象・行事補正後の精度は、発行済みの各版を使って今後評価します。 [基準モデルの採用条件](docs/forecast-daily.md#翌日版の基準モデル) · [採用の根拠](docs/adr/0008-aws-hackathon.md) · [#27](https://github.com/nuance-sudo/buri-hackathon/issues/27)

チーム限定プレビューには 12 月 13 日までの実測と、14 日の前日発行版を収録しています。6〜13 日の過去検証では、Small の[気象補正前後の精度](docs/aws-preview.md#気象補正前後の比較)を比較できます。降水予報が欠けた 8 日は両方に補正前の値を使い、過去検証と事前発行の精度は分けて集計します。ローカルでも発行版を表示できます。検証レポートの第 8 章には Mini・Small・Base の比較条件をまとめています。 [プレビューの運用](docs/aws-preview.md) · [地図の起動手順](docs/loop-harness.md#人流と路面電車の地図で予測を見る) · [人流予測の検証レポート](docs/forecast-study.html) · [地図表示 #35](https://github.com/nuance-sudo/buri-hackathon/issues/35)

### 地図プロトタイプで試せること

アプリ本体に先立って作成した検証用プロトタイプでは、2026 年 1 月 1 日〜12 月 5 日の全 339 日を選べます。27 地点の実測通過数（欠測を含む）、富山地方気象台の時別観測値、選択日に有効な市内電車 GTFS を重ねて確認できます。カレンダーには中心市街地のイベント 18 件と、越中大手市場の開催日程を収録しています。 [地図プロトタイプ](docs/map-prototype.html)

## 開発予定の機能

### RIPPLE — イベント時の街の変化を比較

開催日と基準日の観測通行量を同じ地点・曜日・時間帯で比較し、差分と増減率を地図に表示する予定です。比較条件や気象、欠測、サンプル数を示し、基準値が `0` のときは増減率を未定義とします。イベントの因果効果の推定は対象外です。 [RIPPLE #13](https://github.com/nuance-sudo/buri-hackathon/issues/13)

### 都市分析 AI エージェント — 対話で読み解く（Generative UI）

「富山駅周辺と総曲輪では、通行量が多い時間帯はどう違う？」といった質問に、地図と同じ分析データを参照して答える機能を計画しています。読み取り専用ツールを使い、数値・出典・注記をまとめて表示する予定です。 [都市分析 AI #12](https://github.com/nuance-sudo/buri-hackathon/issues/12)

## 扱うデータと分析の約束事

| データソース | 役割 | データ区分・出典 |
| --- | --- | --- |
| 富山市 AI カメラ（公開 27 地点・52 台） | 1 時間ごとの観測通行量 | 実測。富山市の公開統計を出典表示のうえ利用 |
| 富山地方鉄道 市内電車 GTFS（39 電停） | 電停・系統・軌道の表示と、対象日の予定運行本数の集計 | 予定ダイヤ。GTFS データリポジトリ、CC0 1.0 |
| 気象庁 富山地方気象台（47607） | 気温・降水量・日照時間などを人流と照合 | 実測。気象庁 obsdl の公式時別 CSV を採用 |
| 中心市街地イベントの公表日程 | 開催日・時間帯・会場を記録し、基準日との比較に使用 | 予定。市や主催者が公表した名称・日程・会場などの事実を出典付きで記録 |
| 国土地理院 シームレス空中写真・最適化ベクトルタイル | 空中写真を既定の背景地図に使用。ベクトルタイルは背景の切替候補 | 背景地図。国土地理院の出典と加工の有無を表示 |

### データの扱いと初期スコープ

- **人流**は定点カメラで数えた延べ通過カウントです。同じ人の往復や複数地点の通過も数に含まれます。個人の移動経路やユニーク人数は推定しません。
- **GTFS** は予定ダイヤです。対象日に有効な版とその有効期間を示し、有効な版がなければデータなし（`null`）とします。実運行本数・実車両位置・実乗客数は推定しません。
- **RIPPLE** は比較条件と観測された差分を示します。気象や周辺催事の条件をそろえた基準日の選定は後続の [RIPPLE #13](https://github.com/nuance-sudo/buri-hackathon/issues/13) で扱います。
- **欠損・時刻・出典**はデータ契約で統一します。計測された `0` と未計測の `null` を区別し、日付・曜日・観測時刻は JST（`Asia/Tokyo`）で扱います。実測・予定・推計・行政計画・仮想シナリオ・合成 fixture・未検証の区分と、出典・取得日・データ版を保持します。観測地点の座標は WGS84 の参照座標で、推計の根拠と精度区分を記録しています。 [データ契約](docs/data-contract.md) · [参照座標](data/reference/README.md)
- 実データはソースごとに取得・加工・公開・再配布の条件を確認した範囲で使います。既存のまちナビ（machinavi）は、主催者にコードの流用可否を確認するまで参考資料として扱います。 [データ利用の確認事項](docs/adr/0001-project-foundation.md#未確認事項)
- イベント専用サービス化と、2040 年人口・コンパクトシティ施策の検証は初期スコープの対象外です。

## 仕組み

[構成図のプレビュー](docs/images/architecture.png) で全体像を確認できます。[操作できる HTML](docs/architecture.html) をダウンロードしてブラウザで開くと、地図の表示、翌日の予測、AI への質問を工程ごとにたどれます。実装状況、検証環境、予算配分も確認できます。

**現在**はローカルの DuckDB / Parquet と、版付き S3 配信を読む分析 API を実装済みです。東京のチーム限定プレビューは Amplify に手動配備し、Cognito で 13 経路の読み取りを認証します。Node.js 24 Lambda が DuckDB を使い、非公開 S3 の固定 ZIP 内の Parquet を参照します。日次予測は別の CPU Lambda・EventBridge Scheduler・非公開 S3 で短期運用中です。12 月 14 日に GPU 用の Step Functions を含む専用リソースを撤収しました。 [東京のチーム限定プレビュー](docs/aws-preview.md) · [日次予測の構成](docs/forecast-flow.md)

**移行先**は東京リージョンを第一候補とする AWS 構成です。画面操作は集計済みのデータを使い、追加費用を月 1,000 円程度に抑えることを目指します。次の図は計画で、点線は検証してから採否を決める範囲です。 [ADR 0008](docs/adr/0008-aws-hackathon.md)

```mermaid
flowchart LR
    Sources["人流・気象・GTFS・イベント"] --> Ingest["定期収集 Lambda"]
    Scheduler["EventBridge Scheduler"] --> Ingest
    Ingest --> Bronze["S3 原本・取得台帳"]
    Bronze --> Silver["正規化・S3 Parquet"]
    Silver --> Athena["Athena / Glue Data Catalog"]
    Athena --> Gold["S3 結合・集計"]
    Silver -.-> Forecast["予測モデル比較"] -.-> Gold
    Gold --> Snap["S3 版付き配信 JSON"]
    Snap --> API["分析 API"]
    WebFn["Lambda Web Functions"] -.-> API
    API --> UI["React / MapLibre"]
    Amplify["Amplify Gen 3"] --> UI
```

## 現在地

| 進捗 | 内容 |
| --- | --- |
| 完了済み（#1〜#3） | 企画・開発契約、AWS Emulator の互換性スパイク、検証ハーネスと CI |
| 完了済み（#4〜#6） | 人流・GTFS／地図／建物・イベント／気象の実現性検証、地図描画方針と検証用プロトタイプ |
| 完了済み（#7〜#8） | データ契約、ローカル Adapter、27 地点の参照座標、旧 Fabric 用 ETL と合成入力による Stage 1 の照合 |
| 実装済み（#9） | 分析 API、S3 の版付き配信、React 一覧と Stage 1・2 の検証。 [API 契約](docs/api-contract.md) |
| 実装・ローカル検証済み（#32） | MESH＋の 250 m メッシュから 27 地点の準静的特徴量を生成し、学習・推論の発行時点で利用できる統計版を選ぶ。 [調査・結合結果](docs/data-mesh-plus.md) · [ADR 0006](docs/adr/0006-static-mesh-population-features.md) |
| 実装・ローカル検証済み（#33） | 店舗・道路・道路交通センサス・市営駐車場を 27 地点の 250 m／500 m 圏に結合し、発行時点で使える版を選ぶ。 [データ台帳・集計結果](docs/data-urban-structure.md) |
| 完了済み（#39） | 気象庁の実測を公式 obsdl CSV に統一し、降雪と多段ヘッダーに対応 |
| 完了済み（#10〜#11） | MapLibre GL JS 基盤、PULSE、TRAM と電停への直線アクセス分析 |
| AWS 移行と検証 | S3・Athena・Glue [#45](https://github.com/nuance-sudo/buri-hackathon/issues/45)、Web Functions の比較 [#46](https://github.com/nuance-sudo/buri-hackathon/issues/46)、Amplify と PR プレビュー [#47](https://github.com/nuance-sudo/buri-hackathon/issues/47)、Emulator 拡張 [#48](https://github.com/nuance-sudo/buri-hackathon/issues/48) |
| 基準モデルの初回比較を完了（#27） | 過去データで Mini と基準モデルを比較。Small のアンサンブルと各補正は同じ評価枠で比較し、WAPE 20% 未満を目標に検証する。 [#27](https://github.com/nuance-sudo/buri-hackathon/issues/27) · [追加検証 #69](https://github.com/nuance-sudo/buri-hackathon/issues/69) |
| 実装・短期運用中（#28） | 東京で翌日・当日・午後の予測を CPU の Small に移行。定刻発行と実測到着後の照合を確認する。 [PR #67](https://github.com/nuance-sudo/buri-hackathon/pull/67) · [PR #70](https://github.com/nuance-sudo/buri-hackathon/pull/70) |
| 予測地図を実装（#35） | 地点・時刻別の予測・実測・差分を表示。版付き JSON 配信、モデル別の指標推移と AI の回答との照合は継続する。 [PR #68](https://github.com/nuance-sudo/buri-hackathon/pull/68) · [#35](https://github.com/nuance-sudo/buri-hackathon/issues/35) |
| 予測とデータ整備 | 既存人流の更新・予報の保存・予定の確認 [#29](https://github.com/nuance-sudo/buri-hackathon/issues/29) [#30](https://github.com/nuance-sudo/buri-hackathon/issues/30) [#31](https://github.com/nuance-sudo/buri-hackathon/issues/31)、発行時点で使える特徴量 [#26](https://github.com/nuance-sudo/buri-hackathon/issues/26) |
| 応用・実験 | 都市分析 AI [#12](https://github.com/nuance-sudo/buri-hackathon/issues/12)、RIPPLE [#13](https://github.com/nuance-sudo/buri-hackathon/issues/13)、降雪 [#34](https://github.com/nuance-sudo/buri-hackathon/issues/34)。S3 Tables [#49](https://github.com/nuance-sudo/buri-hackathon/issues/49) と AWS Context [#50](https://github.com/nuance-sudo/buri-hackathon/issues/50) は独立して検証 |
| 展示準備 | チーム限定プレビューを配備済み。配信版の切り戻し、PR 環境の分離、会場端末での通信全断からの再演は未検証。 [PR #71](https://github.com/nuance-sudo/buri-hackathon/pull/71) · [実環境と復旧 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14) · [体験デモ #15](https://github.com/nuance-sudo/buri-hackathon/issues/15) |

### ドキュメント案内

- 進捗・実装順・未確認事項 — [HANDOFF.md](HANDOFF.md) · [GitHub Issues](https://github.com/nuance-sudo/buri-hackathon/issues)
- 開発手順と Stage 1〜4 の検証 — [AGENTS.md](AGENTS.md) · [検証ハーネス](docs/loop-harness.md) · [AWS Emulator の導入と互換性スパイク](docs/aws-emulator-spike.md)
- 現行方針 — [ADR 0008 AWS 移行・予算・展示範囲](docs/adr/0008-aws-hackathon.md)
- 設計の経緯 — [ADR 0001 プロジェクトの責務と開発方針](docs/adr/0001-project-foundation.md) · [ADR 0002 地図描画と可視化](docs/adr/0002-map-rendering-and-visualization.md) · [ADR 0003 データ契約とローカル Adapter](docs/adr/0003-data-contract-and-local-adapter.md) · [ADR 0004 分析 API と S3](docs/adr/0004-analytics-api-and-s3-snapshot.md) · [ADR 0005 気象庁実測データの統一](docs/adr/0005-weather-obsdl-unification.md)
- データ処理と地点情報 — [Lakehouse データ契約](docs/data-contract.md) · [旧 Fabric パイプラインとローカル照合](docs/fabric-pipeline.md) · [AI カメラ 27 地点の参照座標](data/reference/README.md)
- データの調査記録 — [人流](docs/ai-camera-pedestrian-data.md) · [GTFS・地図・建物](docs/gtfs-map-buildings.md) · [イベント・気象](docs/events-weather-data.md)
- 地図の操作と表示例 — [地図プロトタイプ](docs/map-prototype.html)
