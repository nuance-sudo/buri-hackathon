# TOYAMA PULSE

富山市中心市街地の観測通行量と公共交通を地図上で比較し、時間帯や場所による街の活動の違いを読み解く都市分析プロジェクトです。Microsoft Fabric で都市データを統合・分析し、インタラクティブ地図（2.5D）や都市分析エージェントで利用します。成果物はぶり会議ハッカソンの展示と、Zenn Microsoft Fabric コンテストの技術記事です。

## 対象地域と機能

初期の対象候補は富山駅から総曲輪・西町までです。イベント周辺の観測通行量の比較では、2024-04-01 以降を候補とし、気象庁の観測値と対象日に有効な公共交通の予定を重ねます。 [人流データ調査記録](docs/ai-camera-pedestrian-data.md) · [人流データ調査 #4](https://github.com/nuance-sudo/buri-hackathon/issues/4) · [GTFS・地図データ調査記録](docs/gtfs-map-buildings.md) · [GTFS・地図データ調査 #5](https://github.com/nuance-sudo/buri-hackathon/issues/5) · [イベント・気象データ調査](docs/events-weather-data.md)

| 機能 | 位置付け | できること |
| --- | --- | --- |
| PULSE | 基本機能 | 観測地点・時間帯・曜日・天候ごとの通行量を可視化し、比較する |
| TRAM | 基本機能 | 路面電車の路線・電停・予定運行本数と、人流の観測地点との位置関係を示す |
| RIPPLE | 展示用の応用機能 | イベント開催時と通常時の観測通行量を、周辺地点ごとに比較する |

初期スコープの対象外は、イベント専用サービス化、2040 年人口やコンパクトシティ施策の検証、個人の移動経路やユニーク人数の推定、GTFS による実乗客数の推定、イベントによる因果効果の推定です。

## アーキテクチャと開発順序

- **Microsoft Fabric** は都市データの統合・分析を担います。OneLake Lakehouse で原本、正規化済みデータ、集計・結合結果を管理します。ETL は Fabric Notebook の PySpark / Spark SQL で実装します。
- **AWS** はアプリと分析 API の実行・配信を担います。アプリ、分析 API、都市分析 Agent、CDK は TypeScript を使います。S3 は必要に応じて配信スナップショットを保持します。
- **ローカル** では匿名合成入力から DuckDB / Parquet スナップショットを生成し、Fabric と同じ 12 テーブルを TypeScript の Adapter 経由で扱います。AWS 連携は AWS 公式 AWS Emulator で検証します。 [データ契約と実行手順](docs/data-contract.md)

開発は仕様と受入条件から始め、実装、ローカル実行、自動テスト、修正、PR の順に進めます。アプリの最初の目標は、合成 fixture の人流 1 件を API 経由で地図（MapLibre GL JS）に表示し、E2E テストで確かめることです。人流と GTFS・地図・建物データの調査結果は、データ契約と地図実装に引き継ぎます。 [人流データ調査 #4](https://github.com/nuance-sudo/buri-hackathon/issues/4) · [GTFS・地図データ調査 #5](https://github.com/nuance-sudo/buri-hackathon/issues/5) · [最小垂直スライス #9](https://github.com/nuance-sudo/buri-hackathon/issues/9)

検証は、合成 fixture と CI の Stage 1、`make verify-emulator` で CDK・S3・Lambda・HTTP API を通す Stage 2、実 AWS・Fabric に明示的に切り替える Stage 3 の順に進めます。Stage 1 と Stage 2 はクラウド認証なしで実行できます。 [開発手順](AGENTS.md) · [ハーネスの使い方](docs/loop-harness.md) · [実環境の統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14)

## 設計とデータ利用

責務の境界、確定した方針、技術候補、データ契約、未確認事項を ADR に記録しています。既存のまちナビ（machinavi）は主催者に流用可否を確認するまで参考資料として扱います。実データはソースごとに利用条件を確認し、加工・公開・再配布できる範囲を記録します。 [ADR 0001](docs/adr/0001-project-foundation.md) · [ADR 0002](docs/adr/0002-map-rendering-and-visualization.md) · [ADR 0003](docs/adr/0003-data-contract-and-local-adapter.md) · [27 地点の参照座標](data/reference/README.md) · [地図プロトタイプ](docs/map-prototype.html) · [HANDOFF.md](HANDOFF.md)
