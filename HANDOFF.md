# TOYAMA PULSE — 開発セッション引き継ぎ

最終更新: 2026-12-05  
対象リポジトリ: https://github.com/nuance-sudo/buri-hackathon  
状態: 企画・開発契約、検証ハーネス（Stage 1・Stage 2）、および富山市 AI カメラ人流データの実現性検証（#4）を整備済み。次は GTFS・地図・建物データの調査（#5）とイベント・気象データの調査（#6）。

| Issue | 現状と証跡 |
| --- | --- |
| [#1](https://github.com/nuance-sudo/buri-hackathon/issues/1) | 完了。README、ADR、開発手順を整備した。 [PR #16](https://github.com/nuance-sudo/buri-hackathon/pull/16) |
| [#2](https://github.com/nuance-sudo/buri-hackathon/issues/2) | 完了。Emulator 1.0.1046 で S3、Lambda、HTTP API、CDK 生成テンプレートのローカル配備を確認した。公式 Skill v2 の配置と、手順に沿った AWS CLI の疎通も確認した。 [PR #17](https://github.com/nuance-sudo/buri-hackathon/pull/17) · [検証記録](docs/aws-emulator-spike.md#確認結果) |
| [#3](https://github.com/nuance-sudo/buri-hackathon/issues/3) | 完了。合成 fixture のハーネスを導入した。マージ後の CI で通常検証、意図的な失敗の検知、成果物の保存が成功した。 [PR #18](https://github.com/nuance-sudo/buri-hackathon/pull/18) · [CI](https://github.com/nuance-sudo/buri-hackathon/actions/runs/47489579313) |
| [#5](https://github.com/nuance-sudo/buri-hackathon/issues/5) | 調査・文書化済み（ブランチ `issue-5-gtfs-map-buildings`）。GTFS 配布元を `api.gtfs-data.jp`（CC0 1.0、2022-06〜2027-03 履歴確認）へ更新し、PLATEAU 富山市未公開・OSM 高さ率 6.5%・地理院タイルとオフライン地図方針を記録した。**地図を 3D（CesiumJS）のままにするか 2D/2.5D にするかは次回再検討**。 [調査記録](docs/gtfs-map-buildings.md) · [HTML サマリー](docs/gtfs-map-buildings.html) |
| [#4](https://github.com/nuance-sudo/buri-hackathon/issues/4) | 完了（ブランチ `issue-4-ai-camera-data`）。実 CSV 2 系統（日次静的 CP932 3 スキーマ・`/db/` UTF-8 BOM）、期間 2023-02-25〜2026-12-04、欠損/方向/利用条件を記録し、実サンプルと匿名合成 fixture を分離した。 [調査記録](docs/ai-camera-pedestrian-data.md) · [HTML サマリー](docs/ai-camera-pedestrian-data.html) |

## 1. 企画の決定事項

**TOYAMA PULSE（仮称）— 人の動きから、街を読み解く。**

富山市中心市街地（まず富山駅〜総曲輪・西町を候補とする）の人流と公共交通を中心に、Microsoft Fabric で都市データを統合・分析し、3D GIS と AI エージェントで街の活動を理解する都市分析プラットフォームを作る。

- **PULSE（旧案 C）**: 基本機能。人流の地点・時間帯・曜日・天候別の可視化、比較。
- **TRAM（旧案 B）**: 基本機能。路面電車の路線・電停・交通アクセスと人流の位置関係。
- **RIPPLE（旧案 3）**: 応用機能。イベント開催時と通常時の人流を比較し、周辺地点の変化を見せる。ぶり会議で「基盤を使うとこんな分析もできる」と実演する位置付け。プロダクト全体をイベント専用にしない。
- 旧案 A（2040年人口・コンパクトシティの検証）は主題から外した。将来の拡張候補。
- 成果物: ぶり会議ハッカソン展示、Zenn Microsoft Fabric コンテスト技術記事。
- AWS の AI Urban Digital Twin を参考にするが、富山固有の人流・公共交通を主役とする。
- 既存の machinavi は参考資産。既存コード利用可否を主催者に確認するまではコピーしない。

## 2. アーキテクチャ方針

Local First × AWS Native × Loop Engineering。

- AWS: アプリの実行・配信基盤。S3 + CloudFront、API Gateway + Lambda、AWS CDK を候補。AI エージェントは Strands Agents + Bedrock / AgentCore Runtime を候補とし、必要性と互換性を検証して確定する。
- Fabric: データ分析基盤。Data Factory / Notebook、OneLake Lakehouse、Bronze（原本）→ Silver（正規化）→ Gold（時系列・空間結合・集計）。AWS 側の S3 には必要に応じて配信用スナップショットを置く。ライブ GraphQL 連携は選択肢であり、必須ではない。
- UI: React / Vite / TypeScript / CesiumJS / Resium を候補。地図・時間スライダー・比較グラフ、JSON Schema ベースの Generative UI。
- Backend: Python / FastAPI / uv を候補。ドメインロジックと AWS/Fabric アクセスを分離し、Adapter で環境差を吸収する。
- Local: AWS **公式 AWS Emulator** を第一候補とする。確認済みの操作と互換性不足時の代替手順はスパイクに記録した。AgentCore Dev、Mock LLM、DuckDB / Parquet / GeoJSON fixture を候補とする。 [Emulator スパイク](docs/aws-emulator-spike.md)
- 本番サービスや API の対応状況、リージョン、認証方式、モデル、CDK の詳細は未決定。AWS/Fabric への接続なしで回せるテストを優先し、実環境の統合検証を別にする。
- データの扱い: 定点カメラの通行量から個人の移動経路やユニーク人数は推定しない。GTFS の予定便数は実乗客数ではない。イベント時の差分は因果効果と断定しない。欠損とゼロを区別する。日付・観測時刻は JST、出典・取得日・データ版を保持する。

## 3. Loop Engineering

最初に AI コーディングエージェントが自律的に検証できる開発環境を作る。仕様・受入条件 → 実装 → ローカル実行 → 自動テスト → 失敗分析・修正 → PR。

- Stage 1 は合成 fixture の高速ループ。`make setup` 後に `make verify` と `make verify-check-failure` を実行する。GitHub Actions も同じコマンドを使う。 [ハーネスの使い方](docs/loop-harness.md)
- Stage 2 は Linux 上の AWS Emulator。公式パッケージと `make setup-emulator` で準備し、`make verify-emulator` で CDK synth・配備・S3・Lambda・HTTP API を順に検証する。証跡は `.artifacts/emulator/` に残り、`make logs-emulator` で確認できる。 [Emulator の導入と検証](docs/aws-emulator-spike.md)
- Stage 3 は接続先と認証を明示的に切り替えて実 AWS・Fabric を検証する。分析 API の AWS 連携は #9、実環境での受入は #14 で扱う。 [最小垂直スライス #9](https://github.com/nuance-sudo/buri-hackathon/issues/9) · [実環境の統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14)
- AGENTS.md に実行手順、制約、完了条件、テストの証跡を定義。
- pytest・Vitest・Playwright で固定 fixture と最小画面を検証する。Geo UI ではカメラ位置・時刻・画面サイズを固定し、外部タイルに依存しない簡易地図を用意する。
- エージェント評価は文章一致ではなく、ツール選択・数値と出典・構造化 UI・異常時の処理を検証。
- ローカル AWS 認証は専用のダミー資格情報・エンドポイントを使い、本番への誤接続を防止。秘密情報を Git に登録しない。
- 初期の最小垂直スライス: fixture の人流データ → API → 3D 地図 → E2E テスト。完成後に機能を追加する。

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
| #10 | CesiumJS基盤とPULSE人流可視化 |
| #11 | TRAM公共交通レイヤーとアクセス分析 |
| #12 | 都市分析AgentとGenerative UIを実装 |
| #13 | RIPPLEイベント分析を実装 |
| #14 | AWS・Fabric実環境統合と展示準備 |
| #15 | ぶり会議デモ・Zenn Fabric記事を準備 |

各 Issue 本文に目的・優先度・依存関係・受入条件・証跡を定義済み。新規 Issue の重複登録は不要。

次に [GTFS・地図・建物データ調査 #5](https://github.com/nuance-sudo/buri-hackathon/issues/5) と [イベント・気象調査 #6](https://github.com/nuance-sudo/buri-hackathon/issues/6) を並行して進められる。[Fabric データ契約 #7](https://github.com/nuance-sudo/buri-hackathon/issues/7) は #5 の結果も揃ってから着手する。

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

優先して確認するのは、人流 CSV の実ファイル・期間・粒度・座標・欠損・利用条件と、GTFS の履歴・有効期間、富山市の建物データ収録・高さ・利用条件。イベント日時と人流期間の重なり、Fabric の容量と認証、イベント規約・締切・コード再利用可否も未確認。PLATEAU の富山市モデルは以前の公開一覧で見つからなかったため前提にしない。推計・行政計画・実績・仮想シナリオを混同しない。

## 6. 再開用の指示

最新の Issue 状態を確認し、上記の依存関係に沿って着手する。次回再開時はまず `#5` の結果（PLATEAU 未公開・OSM 高さ率 6.5%）を踏まえ、地図表現を 3D（CesiumJS）のままにするか 2D / 2.5D に切り替えるかを検討する。データ調査では、取得・加工・公開・再配布の条件をソースごとに記録する。設計を変更する場合は ADR と該当 Issue に根拠を残す。
