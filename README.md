# TOYAMA PULSE

富山市中心市街地の観測通行量と公共交通を地図上で比較し、時間帯や場所による街の活動の違いを読み解く都市分析プロジェクトです。Microsoft Fabric で都市データを統合・分析し、3D 地図や都市分析エージェントで利用します。成果物はぶり会議ハッカソンの展示と、Zenn Microsoft Fabric コンテストの技術記事です。

## 対象地域と機能

初期の対象候補は富山駅から総曲輪・西町までです。実際に扱う地点と期間は、人流の観測範囲と公共交通データの有効期間を確認して決めます。 [人流データ調査 #4](https://github.com/nuance-sudo/buri-hackathon/issues/4) · [GTFS・地図データ調査 #5](https://github.com/nuance-sudo/buri-hackathon/issues/5)

| 機能 | 位置付け | できること |
| --- | --- | --- |
| PULSE | 基本機能 | 観測地点・時間帯・曜日・天候ごとの通行量を可視化し、比較する |
| TRAM | 基本機能 | 路面電車の路線・電停・予定運行本数と、人流の観測地点との位置関係を示す |
| RIPPLE | 展示用の応用機能 | イベント開催時と通常時の観測通行量を、周辺地点ごとに比較する |

初期スコープの対象外は、イベント専用サービス化、2040 年人口やコンパクトシティ施策の検証、個人の移動経路やユニーク人数の推定、GTFS による実乗客数の推定、イベントによる因果効果の推定です。

## アーキテクチャと開発順序

- **Microsoft Fabric** は都市データの統合・分析を担います。OneLake Lakehouse で原本、正規化済みデータ、集計・結合結果を管理します。
- **AWS** はアプリと分析 API の実行・配信を担います。S3 は必要に応じて配信スナップショットを保持します。
- **ローカル** では AWS 公式 AWS Emulator を第一候補に、合成 fixture とアダプターを使って、実 AWS・Fabric の認証なしで検証ループを回せる構成にします。

開発は仕様と受入条件から始め、実装、ローカル実行、自動テスト、修正、PR の順に進めます。アプリの最初の目標は、合成 fixture の人流 1 件を API 経由で 3D 地図に表示し、E2E テストで確かめることです。先に人流データと GTFS・地図・建物データの調査を並行して進められます。 [人流データ調査 #4](https://github.com/nuance-sudo/buri-hackathon/issues/4) · [GTFS・地図データ調査 #5](https://github.com/nuance-sudo/buri-hackathon/issues/5) · [最小垂直スライス #9](https://github.com/nuance-sudo/buri-hackathon/issues/9)

合成 fixture の開発ハーネス、Makefile、GitHub Actions は運用中です。実 AWS・Fabric の認証なしで、ローカルの検証画面とテストの失敗検知を確認できます。AWS Emulator では S3、Lambda、HTTP API、CDK 生成テンプレートのローカル配備を確認済みです。 [開発手順](AGENTS.md) · [ハーネスの使い方](docs/loop-harness.md) · [Emulator スパイク](docs/aws-emulator-spike.md)

## 設計とデータ利用

責務の境界、確定した方針、技術候補、データ契約、未確認事項を ADR に記録しています。既存のまちナビ（machinavi）は主催者に流用可否を確認するまで参考資料として扱います。実データはソースごとに利用条件を確認し、加工・公開・再配布できる範囲を記録します。 [ADR 0001](docs/adr/0001-project-foundation.md) · [HANDOFF.md](HANDOFF.md)
