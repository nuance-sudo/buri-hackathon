# TOYAMA PULSE

**人の動きから、街を読み解く。**

TOYAMA PULSE は、富山市中心市街地（富山駅〜総曲輪・西町の約 2 km 四方）の人流・路面電車・気象・イベントを統合する都市分析プラットフォームです。3D の街並みに人流の波紋と市内電車を重ね、時間帯や場所による街の活動の違いを読み解きます。

![富山駅周辺の3D俯瞰図。2026年5月1日8時台の駅前13地点の延べ通過人数は5,860人](docs/images/pulse-city.png)

*富山駅の朝。2026 年 5 月 1 日 8 時台の通過人数と、8 時 41 分の予定ダイヤを使った描画例です。市電の位置は電停間を補間し、歩行者は通過量に応じた記号で表しています。*

実データで起動すると、[3D街並み](docs/pulse-buildings.md)が開きます。「背景」で地理院地図に切り替えても、選択した時刻と地点はそのままです。[ローカルで試す](docs/loop-harness.md#富山-27-地点をローカルで確認する)ときは、富山駅にズームして朝と昼の人通りを比べてみてください。

2027 年 1 月 9 日の [BuriKaigi 2027 ハッカソン](https://toyama-eng.connpass.com/event/414926/) で、富山駅と総曲輪の人流や電車の予定本数を来場者が比較できる展示を目指します。

[開発ロードマップのプレビュー](docs/images/roadmap.png) で展示までの日程を確認できます。[操作できる HTML](docs/roadmap.html) をダウンロードしてブラウザで開くと、6 フェーズの作業と関連 Issue、完了の目安を確認できます。

## できること

PULSE と TRAM はローカルと東京のチーム限定プレビューで利用できます。FORECAST は AWS で日次予測を運用中です。地図で予測・実測・差分を切り替えて確認できます。イベント開催時の属性別比較は [#76](https://github.com/nuance-sudo/buri-hackathon/issues/76)、都市分析 AI は [#12](https://github.com/nuance-sudo/buri-hackathon/issues/12) で検討しています。

以下は、地理院の航空写真に切り替えた 2026 年 12 月 13 日 12 時台（日本時間）の[ローカル画面](docs/loop-harness.md#人流と路面電車の地図で予測を見る)です。実測と、後から再計算した過去検証の予測を表示しています。

<details>
<summary>画面に使用したデータと地図の出典</summary>

人流は[富山市 AI カメラ人流データ](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html)、運行予定は[富山地方鉄道の市内電車 GTFS](data/reference/README.md#富山市内電車の路線形状)、気象は[気象庁](https://www.data.jma.go.jp/risk/obsdl/)の観測値と [Open-Meteo](https://open-meteo.com/en/docs/single-runs-api) の予報（JMA・ECMWF、[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）を加工して使用しています。冒頭の俯瞰図は [OpenStreetMap](https://www.openstreetmap.org/copyright) の建物・道路と富山市の資料などを加工しています。建物の高さには推定値を含み、表示用に縮尺を調整しています。以下の画面の背景は[国土地理院のシームレス空中写真](https://maps.gsi.go.jp/development/ichiran.html)を調光し、[観測地点の参照座標](data/reference/README.md)には [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) のデータも使用しています。

</details>

### PULSE — 人流の鼓動を可視化

![富山駅周辺の通行量を示すパルス波紋と、駅前エリアの予測・実測グラフ](docs/images/pulse.png)

富山市の AI カメラ 27 地点の通行量を、波紋の大きさと色で表します。時間スライダーを動かすと、人通りが多い場所が時間帯によってどう変わるかを追えます。

12 時台の駅前エリアでは、13 地点で延べ 9,188 人が通過しました。グラフの破線は予測、実線は実測です。

### TRAM — 路面電車と街のつながり

![系統別の路線図と桜橋電停の発車予定、駅前エリアの予測と実測](docs/images/tram.png)

電停を選ぶと、発車予定や最寄りの人流観測地点までの直線距離が分かります。桜橋では 12 時台に 20 本、1 日で 307 本の発車が予定されています。

富山地方鉄道の市内電車 39 電停の予定ダイヤを、系統別の色分けと時間帯別の運行本数で表示します。「電車アクセス」では、観測地点から半径 250 m・500 m 以内にある電停を探せます。

### FORECAST — 翌日の人流を予測

![総曲輪エリアの予測と実測、地点ごとの予測差を示す地図](docs/images/forecast-backtest.png)

Chronos-3 Small で翌日の通行量を 1 時間ごとに予測します。駅前・総曲輪のエリア別、または観測地点別に実測と見比べられます。

**過去検証**（2026 年 11 月 1 日〜12 月 5 日、26 地点・5〜23 時台の共通 14,820 枠）

| 予測方法 | MAE | WAPE |
| --- | ---: | ---: |
| 過去 4 週の同曜日・同時刻平均 | 69.52 人 | 29.48% |
| Small 単体 | 61.23 人 | 25.97% |
| Small ＋ LightGBM | 58.48 人 | 24.80% |
| Mini ＋ LightGBM ＋ 降水・地点別補正 | 53.20 人 | 22.56% |
| **Small ＋ LightGBM ＋ 降水・地点別補正** | **52.97 人** | **22.46%** |

[予測の仕組み](docs/forecast-flow.md) · [比較条件と検証結果](docs/forecast-rain.md#small) · [12 月 6〜13 日の検証](docs/aws-preview.md#気象補正前後の比較)

### 地図プロトタイプで試せること

アプリ本体に先立って作成した検証用プロトタイプでは、2026 年 1 月 1 日〜12 月 5 日の全 339 日を選べます。27 地点の実測通過数（欠測を含む）、富山地方気象台の時別観測値、選択日に有効な市内電車 GTFS を重ねて確認できます。カレンダーには中心市街地のイベント 18 件と、越中大手市場の開催日程を収録しています。 [地図プロトタイプ](docs/map-prototype.html)

## 開発予定の機能

### イベント開催時の比較

商店街や主催者が次の催事で案内係を配置する場所と時間を選べるよう、開催日と普段の通行量を比較する案です。[#75](https://github.com/nuance-sudo/buri-hackathon/issues/75) で現場の判断基準を確認し、[#76](https://github.com/nuance-sudo/buri-hackathon/issues/76) で同じ地点・曜日・時間帯の通過数と年代別・性別の構成比を比較します。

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
- **イベント比較**では、天候や併催、欠測の影響を考慮し、観測した差だけから催事の因果効果を断定しません。独立した RIPPLE 画面（[#13](https://github.com/nuance-sudo/buri-hackathon/issues/13)）は見送りました。
- **欠損・時刻・出典**はデータ契約で統一します。計測された `0` と未計測の `null` を区別し、日付・曜日・観測時刻は JST（`Asia/Tokyo`）で扱います。実測・予定・推計・行政計画・仮想シナリオ・合成 fixture・未検証の区分と、出典・取得日・データ版を保持します。観測地点の座標は WGS84 の参照座標で、推計の根拠と精度区分を記録しています。 [データ契約](docs/data-contract.md) · [参照座標](data/reference/README.md)
- 実データはソースごとに取得・加工・公開・再配布の条件を確認した範囲で使います。既存のまちナビ（machinavi）は、主催者にコードの流用可否を確認するまで参考資料として扱います。 [データ利用の確認事項](docs/adr/0001-project-foundation.md#未確認事項)
- イベント専用サービス化と、2040 年人口・コンパクトシティ施策の検証は初期スコープの対象外です。

## 仕組み

![東京のチーム限定プレビュー。Amplify と Cognito、API Gateway と分析 Lambda、配信用 S3、定期実行する予測と更新の Lambda](docs/images/aws-preview-architecture.png)

- **画面と認証**　React / Vite の静的ファイルを Amplify に手動配備します。Cognito でログインしたメンバーだけが、API Gateway HTTP API の全 13 経路で分析データを取得できます。PR ごとのプレビュー（[#47](https://github.com/nuance-sudo/buri-hackathon/issues/47)）は見送りました。GitHub のマージ時にも自動配備は行いません。
- **地図の表示**　Node.js 24 の通常の Lambda が DuckDB で非公開 S3 の配信版に含まれる Parquet を検索します。カレンダーで月を移動すると[地図の人流を先読み](docs/api-contract.md#地図の人流を月単位で読む)し、直近に使った最大 3 か月分を再利用します。
- **毎朝の更新**　[日次予測](docs/forecast-flow.md)と配信更新は別の Lambda です。毎朝 08:40（日本時間）に、前日までの実測と発行済み予測を検証して[配信用 ZIP を更新](docs/aws-preview.md#毎朝の人流更新)します。分析 API は予測台帳に直接アクセスしません。

[操作できる構成図](docs/architecture.html) · [構成図のプレビュー](docs/images/architecture.png) · [配備と復旧](docs/aws-preview.md) · [設計判断と予算](docs/adr/0008-aws-hackathon.md) · [AWS 公式アイコン](https://aws.amazon.com/architecture/icons/)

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
| AWS の検証完了 | [集計試験](docs/aws-analytics.md) [#45](https://github.com/nuance-sudo/buri-hackathon/issues/45)、[Emulator の検証](docs/aws-emulator-spike.md) [#48](https://github.com/nuance-sudo/buri-hackathon/issues/48)、[Web Functions 比較](docs/web-functions.md) [#46](https://github.com/nuance-sudo/buri-hackathon/issues/46) を完了。東京の実測版は API Gateway と通常の Lambda を継続。 |
| 予測モデルを比較（#27・#69） | 補正後の Small は過去検証で WAPE 22.46%。目標は 20% 未満。 [#27](https://github.com/nuance-sudo/buri-hackathon/issues/27) · [追加検証 #69](https://github.com/nuance-sudo/buri-hackathon/issues/69) |
| 日次予測を運用中 | 東京の CPU Lambda で Chronos-3 Small を実行。[#28](https://github.com/nuance-sudo/buri-hackathon/issues/28) の進捗管理終了後も発行と実測照合は継続。 [運用時刻](docs/forecast-flow.md) |
| 予測地図 | 予測・実測・差分と過去検証を表示。前日発行分のモデル別指標推移と AI の回答の照合は [#35](https://github.com/nuance-sudo/buri-hackathon/issues/35) で継続。 |
| 予測とデータ整備 | [#29](https://github.com/nuance-sudo/buri-hackathon/issues/29) で[過年度の人流](docs/aws-preview.md#過年度の人流)を反映。予報 [#30](https://github.com/nuance-sudo/buri-hackathon/issues/30) と予定 [#31](https://github.com/nuance-sudo/buri-hackathon/issues/31) の履歴から、発行時点で使えた特徴量を [#26](https://github.com/nuance-sudo/buri-hackathon/issues/26) で検証。 |
| 応用・実験 | 利用場面 [#75](https://github.com/nuance-sudo/buri-hackathon/issues/75) と属性別分析 [#76](https://github.com/nuance-sudo/buri-hackathon/issues/76) を優先。属性別予測 [#77](https://github.com/nuance-sudo/buri-hackathon/issues/77)、都市分析 AI [#12](https://github.com/nuance-sudo/buri-hackathon/issues/12)、降雪 [#34](https://github.com/nuance-sudo/buri-hackathon/issues/34)、AWS Context [#50](https://github.com/nuance-sudo/buri-hackathon/issues/50) は別に検討。S3 Tables [#49](https://github.com/nuance-sudo/buri-hackathon/issues/49) は見送り。 |
| 展示準備 | [#14](https://github.com/nuance-sudo/buri-hackathon/issues/14) で実環境の統合、合成版の切り戻しとローカル復旧を検証。会場端末での[通信断と復帰](docs/aws-rehearsal.md)は [#15](https://github.com/nuance-sudo/buri-hackathon/issues/15) で確認。 |

### ドキュメント案内

- 進捗・実装順・未確認事項 — [HANDOFF.md](HANDOFF.md) · [GitHub Issues](https://github.com/nuance-sudo/buri-hackathon/issues)
- 開発手順と Stage 1〜4 の検証 — [AGENTS.md](AGENTS.md) · [検証ハーネス](docs/loop-harness.md) · [AWS Emulator の導入と互換性スパイク](docs/aws-emulator-spike.md)
- 現行方針 — [ADR 0008 AWS 移行・予算・展示範囲](docs/adr/0008-aws-hackathon.md)
- 設計の経緯 — [ADR 0001 プロジェクトの責務と開発方針](docs/adr/0001-project-foundation.md) · [ADR 0002 地図描画と可視化](docs/adr/0002-map-rendering-and-visualization.md) · [ADR 0003 データ契約とローカル Adapter](docs/adr/0003-data-contract-and-local-adapter.md) · [ADR 0004 分析 API と S3](docs/adr/0004-analytics-api-and-s3-snapshot.md) · [ADR 0005 気象庁実測データの統一](docs/adr/0005-weather-obsdl-unification.md)
- データ処理と地点情報 — [Lakehouse データ契約](docs/data-contract.md) · [旧 Fabric パイプラインとローカル照合](docs/fabric-pipeline.md) · [AI カメラ 27 地点の参照座標](data/reference/README.md)
- データの調査記録 — [人流](docs/ai-camera-pedestrian-data.md) · [GTFS・地図・建物](docs/gtfs-map-buildings.md) · [イベント・気象](docs/events-weather-data.md)
- 地図の操作と表示例 — [地図プロトタイプ](docs/map-prototype.html)
- 建物高さの制作環境 — [TOYAMA 3D Lab・Codex Cloud の準備と再開](docs/map-lab-cloud.md) · [総曲輪の実建物10棟パイロット](docs/sogawa-building-pilot.md)
