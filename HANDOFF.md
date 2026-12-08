# TOYAMA PULSE — 開発セッション引き継ぎ

最終更新: 2026-12-08\
対象リポジトリ: https://github.com/nuance-sudo/buri-hackathon  
状態: 企画・開発契約、検証ハーネス（Stage 1・Stage 2）、人流調査（#4）、GTFS・地図・建物調査（#5）と地図の採用方針を文書化済み。#6 で実イベント 3 件と比較対象 8 日を照合し、#7 でデータ契約、Adapter、27 地点の参照座標を整備した。#8 で Fabric 用 ETL と Stage 1 の独立パリティを実装した。#9 で AWS 分析 API、版付き S3 配信、React 一覧を接続した。#39 で実測気象を obsdl に統一した。#10 で PULSE の地図と #32／#33 の都市特徴量を統合した。#11 で TRAM の路線表示、GTFS 予定ダイヤと電停アクセス分析を統合した。次は #14 の実環境統合、#30 の気象整備と #26〜#28 の予測実験。 [ADR 0002](docs/adr/0002-map-rendering-and-visualization.md)

| Issue | 現状と証跡 |
| --- | --- |
| [#1](https://github.com/nuance-sudo/buri-hackathon/issues/1) | 完了。README、ADR、開発手順を整備した。 [PR #16](https://github.com/nuance-sudo/buri-hackathon/pull/16) |
| [#2](https://github.com/nuance-sudo/buri-hackathon/issues/2) | 完了。Emulator 1.0.1046 で S3、Lambda、HTTP API、CDK 生成テンプレートのローカル配備を確認した。公式 Skill v2 の配置と、手順に沿った AWS CLI の疎通も確認した。 [PR #17](https://github.com/nuance-sudo/buri-hackathon/pull/17) · [検証記録](docs/aws-emulator-spike.md#確認結果) |
| [#3](https://github.com/nuance-sudo/buri-hackathon/issues/3) | 完了。合成 fixture のハーネスを導入した。マージ後の CI で通常検証、意図的な失敗の検知、成果物の保存が成功した。 [PR #18](https://github.com/nuance-sudo/buri-hackathon/pull/18) · [CI](https://github.com/nuance-sudo/buri-hackathon/actions/runs/47489579313) |
| [#5](https://github.com/nuance-sudo/buri-hackathon/issues/5) | GTFS 配布元 `api.gtfs-data.jp`（CC0 1.0、2022-06〜2027-03 の履歴）、PLATEAU 富山市未公開、OSM の高さ・階数属性率 6.5% を確認済み。試作での比較を経て MapLibre GL JS の 2D / 2.5D 表示とオフライン構成を採用した。Issue 本文・コメントへの反映は次回作業。 [調査記録](docs/gtfs-map-buildings.md) · [HTML サマリー](docs/gtfs-map-buildings.html) · [ADR 0002](docs/adr/0002-map-rendering-and-visualization.md) · [地図プロトタイプ](docs/map-prototype.html) |
| [#4](https://github.com/nuance-sudo/buri-hackathon/issues/4) | 完了。実 CSV 2 系統（日次静的 CP932 3 スキーマ・`/db/` UTF-8 BOM）、期間 2023-02-25〜2026-12-04、欠損/方向/利用条件を記録し、実サンプルと匿名合成 fixture を分離した。 [調査記録](docs/ai-camera-pedestrian-data.md) · [HTML サマリー](docs/ai-camera-pedestrian-data.html) |
| [#6](https://github.com/nuance-sudo/buri-hackathon/issues/6) | 公式情報で開催を確認した 3 件を選定し、開催日・基準日候補の計 8 日で人流・気象・GTFS を照合した。気象庁を主ソースに採用。 [調査記録](docs/events-weather-data.md) · [HTML サマリー](docs/events-weather-data.html) |
| [#7](https://github.com/nuance-sudo/buri-hackathon/issues/7) | Silver 8・Gold 4 テーブルのレジストリ、ビルダー、DuckDB / Fabric Adapter、契約エクスポートとパリティ CLI を TypeScript に統一した。Fabric 形式の独立出力は #8 の Stage 1 で照合済み。 [データ契約](docs/data-contract.md) · [ADR 0003](docs/adr/0003-data-contract-and-local-adapter.md) · [参照座標](data/reference/README.md) |
| [#8](https://github.com/nuance-sudo/buri-hackathon/issues/8) | Bronze 取得台帳、Silver 8・Gold 4 テーブル、Notebook 4 本、Data Factory 定義、Parquet・GeoJSON 3 層を実装。合成入力の 2 回実行で重複 0、既存 Adapter とのパリティ 4 項目で差分 0。実 Fabric は #14 に引き継ぐ。 [実行手順](docs/fabric-pipeline.md) |
| [#9](https://github.com/nuance-sudo/buri-hackathon/issues/9) | 分析 API、全 12 テーブルの JSON 配信、再配備なしの版切替、React 一覧を実装。Stage 2 の対象を TypeScript CDK の分析 API スタックに移行した。 [API 契約](docs/api-contract.md) · [ADR 0004](docs/adr/0004-analytics-api-and-s3-snapshot.md) |
| [#10](https://github.com/nuance-sudo/buri-hackathon/issues/10) | MapLibre WebGL 3 層パルス・4 表示モード、既定展開の月切替カレンダー＆イベント開催地ピン、ラベル位置固定、1:1 推移 HUD、250m/500m 集計圏リング＋右ドロワー（#32 MESH＋・#33 Overture POI/道路・2 地点比較・#9 明細表継承）を統合。分析 API 6 経路追加と任意 `extensionTables` 配信、SageMaker 模擬プロキシ E2E、27 地点ローカルプレビューを整備。 [API 契約](docs/api-contract.md) · [プレビューと検証](docs/loop-harness.md#富山-27-地点をローカルで確認する) |
| [#11](https://github.com/nuance-sudo/buri-hackathon/issues/11) | 共用軌道のダイヤ密度グローと系統別カラー、電停別予定本数、ライブ計器、直線距離圏と電車アクセスを統合。3 API 経路と任意の `tramNetwork` を追加し、展示向けに長文注記を整理して出典を右ドロワー「出典」タブへ集約、ポップアップの地図枠内収まりを補正した。プロトタイプ由来プレビューは収録済みの 05〜23 時と GTFS 2 版を使用。 [API 契約](docs/api-contract.md) · [路線形状の出典](data/reference/README.md#富山市内電車の路線形状) |
| [#39](https://github.com/nuance-sudo/buri-hackathon/issues/39) | 気象庁の `etrn` 由来データを除外し、8 日分の公式 obsdl CSV 原本と取得証跡に差し替えた。日照の夜間表記差 82 セルを確認し、イベント比較の集計値は一致した。Silver に降雪を追加し、2 行・3 行ヘッダーの数値形式に対応した。 [ADR 0005](docs/adr/0005-weather-obsdl-unification.md) · [日別原本](data/samples/toyama-events-weather/README.md) |

## #32 準静的な人口・施設圏域特徴量

MESH＋公式 ZIP 4 件を取得し、R3〜R7 の 27 地点×250 m／500 m を TypeScript と Fabric 用 Python で実装・ローカル照合済み。既存の発行時刻と地点 ID から使える版を選べる。年齢構成は e-Stat を補完候補として記録し、#27 E の精度比較と Fabric 実環境は後続で扱う。 [調査・27 地点の結果](docs/data-mesh-plus.md) · [ADR 0006](docs/adr/0006-static-mesh-population-features.md)

## #33 準静的な都市構造特徴量

Overture の公開 GeoParquet、2021 年度道路交通センサス、令和 6 年度の市営駐車場利用実績を 27 地点に結合した。TypeScript／Fabric 用 Python／ローカル PySpark で 54 行を照合済み。#27 Model E には発行時刻で版を選ぶ左結合を提供した。予測改善の比較と OneLake 接続は後続で扱う。 [利用条件・カバレッジ・再現手順](docs/data-urban-structure.md) · [ADR 0007](docs/adr/0007-urban-structure-static-features.md)

## 1. 企画の決定事項

**TOYAMA PULSE（仮称）— 人の動きから、街を読み解く。**

富山市中心市街地（富山駅〜総曲輪・西町の約 2 km 四方を中心とする）の人流と公共交通を軸に、Microsoft Fabric で都市データを統合・分析し、インタラクティブ地図（2.5D）と AI エージェントで街の活動を理解する都市分析プラットフォームを作る。 [ADR 0002](docs/adr/0002-map-rendering-and-visualization.md)

- **PULSE（旧案 C）**は基本機能。数値付きパルス波紋を既定とし、人流を地点・時間帯・曜日・天候別に可視化して比較する。
- **TRAM（旧案 B）**は基本機能。共用軌道を重複のない区間にまとめ、GTFS の予定本数に応じたダイヤ密度グローと主要電停の本数・ミニバーで人流との位置関係を示す。
- **RIPPLE（旧案 3）**は展示用の応用機能。イベント時と基準日の人流を地点別に比較し、差分ピンと増減率を示す。観測された差分からイベントの因果効果は断定できない旨を添える。
- 旧案 A（2040年人口・コンパクトシティの検証）は主題から外した。将来の拡張候補。
- 成果物: ぶり会議ハッカソン展示、Zenn Microsoft Fabric コンテスト技術記事。
- AWS の AI Urban Digital Twin を参考にするが、富山固有の人流・公共交通を主役とする。
- 既存の machinavi は参考資産。既存コード利用可否を主催者に確認するまではコピーしない。

## 2. アーキテクチャ方針

Local First × AWS Native × Loop Engineering。

- AWS: アプリの実行・配信基盤。API Gateway + Lambda、S3 の配信スナップショット、TypeScript CDK を #9 で採用。CloudFront は配信候補。AI エージェントは Strands Agents TypeScript SDK + Bedrock / AgentCore Runtime を候補とし、必要性と互換性を検証して確定する。
- Fabric: データ分析基盤。Data Factory / Notebook、PySpark / Spark SQL の ETL（#8）、OneLake Lakehouse、Bronze（原本）→ Silver（正規化）→ Gold（時系列・空間結合・集計）。AWS 側の S3 には必要に応じて配信用スナップショットを置く。ライブ GraphQL 連携は選択肢であり、必須ではない。
- UI は React / Vite / TypeScript を候補とし、地図の描画は MapLibre GL JS を採用する。背景地図は暗めに調光した地理院のシームレス空中写真を既定とし、PMTiles のダークテーマや地理院淡色地図に切り替えられる構成とする。時間スライダーに 1 日推移のミニグラフとライブ計器 HUD を統合する。Generative UI は JSON Schema ベースを候補とする。 [ADR 0002](docs/adr/0002-map-rendering-and-visualization.md)
- 分析 API・データ契約・ローカル Adapter・CDK は TypeScript。Node.js と `@duckdb/node-api` を使い、AWS/Fabric アクセスを非同期 Repository の実装にまとめる。
- Local: AWS **公式 AWS Emulator** を第一候補とする。確認済みの操作と互換性不足時の代替手順はスパイクに記録した。AgentCore Dev、Mock LLM、DuckDB / Parquet / GeoJSON fixture を候補とする。 [Emulator スパイク](docs/aws-emulator-spike.md)
- 本番サービスや API の対応状況、リージョン、認証方式、モデル、CDK の詳細は未決定。AWS/Fabric への接続なしで回せるテストを優先し、実環境の統合検証を別にする。
- データの扱い: 定点カメラの通行量から個人の移動経路やユニーク人数は推定しない。GTFS の予定便数は実乗客数ではない。イベント時の差分は因果効果と断定しない。欠損とゼロを区別する。日付・観測時刻は JST、出典・取得日・データ版を保持する。

## 3. Loop Engineering

最初に AI コーディングエージェントが自律的に検証できる開発環境を作る。仕様・受入条件 → 実装 → ローカル実行 → 自動テスト → 失敗分析・修正 → PR。

- Stage 1 は合成 fixture の高速ループ。`make setup` 後に `make verify` と `make verify-check-failure` を実行する。GitHub Actions も同じコマンドを使う。 [ハーネスの使い方](docs/loop-harness.md)
- Stage 2 は Linux 上の AWS Emulator。公式パッケージと `make setup-emulator` で準備し、`make verify-emulator` で CDK synth・配備・S3・Lambda・HTTP API を順に検証する。証跡は `.artifacts/emulator/` に残り、`make logs-emulator` で確認できる。 [Emulator の導入と検証](docs/aws-emulator-spike.md)
- Stage 3 は接続先と認証を明示的に切り替えて実 AWS・Fabric を検証する。実 Fabric の出力と S3 公開、AWS のランタイム・IAM・CORS・認証・ログ・コストの受入は #14 で扱う。 [最小垂直スライス #9](https://github.com/nuance-sudo/buri-hackathon/issues/9) · [実環境の統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14)
- AGENTS.md に実行手順、制約、完了条件、テストの証跡を定義。
- pytest・Vitest・Playwright で固定 fixture と最小画面を検証する。地図 E2E はカメラ位置・時刻・画面サイズを固定し、ローカル空スタイル、経緯度グリッド GeoJSON、匿名合成 fixture を使う。描画ライブラリもローカル配信し、外部通信はゼロとする。 [ADR 0002](docs/adr/0002-map-rendering-and-visualization.md)
- エージェント評価は文章一致ではなく、ツール選択・数値と出典・構造化 UI・異常時の処理を検証。
- ローカル AWS 認証は専用のダミー資格情報・エンドポイントを使い、本番への誤接続を防止。秘密情報を Git に登録しない。
- 合成 fixture → API → PULSE を E2E で確認する。オフライン地図、明細表、都市プロファイル、模擬 SageMaker プロキシを含む。

## 4. 登録済み Issue

一覧: https://github.com/nuance-sudo/buri-hackathon/issues

| Issue | タスク |
|---|---|
| #1 | プロジェクト仕様・開発契約を整備 |
| #2 | AWS Emulatorの導入・互換性スパイク |
| #3 | Loop EngineeringハーネスとCIを構築 |
| #4 | 富山市AIカメラ人流データの実現性検証 |
| #5 | GTFS・地図・建物データの実現性検証 |
| #6 | イベント・気象データの実現性検証 |
| #7 | Fabric Lakehouseのデータ契約とローカルAdapter |
| #8 | Fabric収集・変換・集計パイプラインを実装 |
| #9 | AWS上の分析APIとS3配信の垂直スライス |
| #10 | MapLibre GL JS 基盤と PULSE 人流可視化 |
| #12 | 都市分析AgentとGenerative UIを実装 |
| #13 | RIPPLEイベント分析を実装 |
| #14 | AWS・Fabric実環境統合と展示準備 |
| #15 | ぶり会議デモ・Zenn Fabric記事を準備 |

各 Issue 本文に目的・優先度・依存関係・受入条件・証跡を定義済み。新規 Issue の重複登録は不要。

#7 は #4・#5・#6 の調査結果を使い、AI カメラ 27 地点の WGS84 参照座標マスタと精度区分、イベントの日別時間帯と気象の品質・欠測を含むデータ契約を整備した。 [イベント・気象調査 #6](https://github.com/nuance-sudo/buri-hackathon/issues/6) · [Fabric データ契約 #7](https://github.com/nuance-sudo/buri-hackathon/issues/7)

## 5. 参考リンク・未確認事項

- ぶり会議: https://toyama-eng.connpass.com/event/414926/
- Zenn Fabric コンテスト: https://zenn.dev/contests/microsoft-fabric-2026
- 既存 machinavi: https://github.com/nuance-sudo/machinavi
  - 以前の調査では Cesium/Resium のビューア・カメラ移動・用途地域 GeoJSON 描画・商圏パネルが実装済み。高岡向けの固定データに依存。動作テスト未実施。
- AWS 展示資料: https://d2908q01vomqb2.cloudfront.net/b3f0c7f6bb763af1be91d9e74eabfeb199dc1f1f/2026/12/03/20261203_japanbuild2026_overview.pdf
- AWS Emulator: https://aws.amazon.com/jp/blogs/news/test-your-applications-against-aws-locally-with-aws-emulator/
- AWS Emulator 公式 Skill: https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-agent.html
- 人流: https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html
- 人流 CSV: https://toyama-ai.com/toyama_aicamera/db/
- 人流研究事例: https://www.city.toyama.lg.jp/business/shokogyo/1010599/1018379.html
- GTFS: https://gtfs-data.jp/（API: `https://api.gtfs-data.jp/v2/feeds?pref=16`、`chitetsu/chitetsushinaidensha`、CC0 1.0。旧 `opendata.pref.toyama.jp` は NXDOMAIN）
- 気象: https://www.data.jma.go.jp/risk/obsdl/
- イベント: https://siminplaza.co.jp/grandplaza/event
- MESH＋（人口・補助データ）: https://www.city.toyama.lg.jp/shisei/machizukuri/1015125/1014857.html
- PLATEAU: https://www.mlit.go.jp/plateau/open-data/
- 建物代替: https://cesium.com/platform/cesium-ion/content/cesium-osm-buildings/ / https://docs.overturemaps.org/guides/buildings/

残る確認事項は、AI カメラの参照座標と精度区分、AI カメラサイト気象 CSV の出所・再配布条件、RIPPLE の気象・周辺催事を揃えた基準日、Fabric の容量と認証、イベント規約・締切・コード再利用可否。推計・行政計画・実績・仮想シナリオを混同しない。 [ADR 0001](docs/adr/0001-project-foundation.md#未確認事項)

## 6. 再開用の指示

地図の採用方針は ADR 0002 で確定済み。最新の Issue 状態を確認し、#8 の Fabric 実行手順と #9 の API 契約を参照する。#10 では分析 API を使い、MapLibre GL JS 上で地点・中核時間・品質・出典を表示する。#12 では Strands Agents TypeScript SDK のツールに同じ Repository を渡す。#13 では気象条件とサンプル数を表示し、#14 では実 Fabric の独立出力を `npm run parity` で照合する。#5 には調査と採用方針の証跡を反映し、#10 は既存 Issue の MapLibre GL JS とオフライン E2E の方針に沿って実装する。データ調査では、取得・加工・公開・再配布の条件をソースごとに記録する。 [ADR 0002](docs/adr/0002-map-rendering-and-visualization.md) · [#6](https://github.com/nuance-sudo/buri-hackathon/issues/6) · [#7](https://github.com/nuance-sudo/buri-hackathon/issues/7) · [#5](https://github.com/nuance-sudo/buri-hackathon/issues/5) · [#10](https://github.com/nuance-sudo/buri-hackathon/issues/10) · [#11](https://github.com/nuance-sudo/buri-hackathon/issues/11)

#30 は [ADR 0005 の実測データの引き渡し](docs/adr/0005-weather-obsdl-unification.md#実測データの引き渡し) に従い、`format: "obsdl"` の時別原本と取得メタデータを版付きで保存する。#26 は実測と予報を区別し、予測発行時点で取得済みの版で特徴量を組む。#27 と #28 には同じ観測時刻・品質・版を渡し、将来時点の実測は予測後の照合に使う。旧試行成果物の隔離と配備確認は ADR 0005 の手順を参照する。 [#30](https://github.com/nuance-sudo/buri-hackathon/issues/30) · [#26](https://github.com/nuance-sudo/buri-hackathon/issues/26) · [#27](https://github.com/nuance-sudo/buri-hackathon/issues/27) · [#28](https://github.com/nuance-sudo/buri-hackathon/issues/28)
