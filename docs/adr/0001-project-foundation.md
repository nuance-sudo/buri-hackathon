# ADR 0001 プロジェクトの責務分担と開発契約

> 2026-12-11 [ADR 0008](0008-aws-hackathon.md) で更新。以下は当初の責務分担です。分析と配信を AWS に集約し、Fabric 容量・認証は未確認事項から外しました。データの扱いと利用条件の確認は継続します。

2026-12-05 採用。採用範囲は責務分担、Local First の開発方針、データを扱う原則です。個別サービスの選定、データの物理スキーマ、連携方式は後続 Issue で検証します。 [Issue #1](https://github.com/nuance-sudo/buri-hackathon/issues/1) · [HANDOFF.md](../../HANDOFF.md)

## 決定事項

| 領域 | 責務 |
| --- | --- |
| Microsoft Fabric | OneLake Lakehouse で都市データを統合・分析する。Bronze に取得した原本、Silver に正規化済みデータ、Gold に時系列集計・空間結合などの分析結果を置く |
| AWS | アプリの実行・配信と分析 API の実行を担う。アプリへの配信が必要な場合は、Fabric の分析結果を版付きスナップショットとして S3 に置く |
| ローカル | 合成 fixture とアダプターでデータ契約を再現する。AWS 連携の検証は AWS 公式 AWS Emulator を第一候補とする。実 AWS・Fabric の認証なしで通常の検証を反復できるようにする |

アプリのドメインロジックとデータアクセスを分離し、ローカル fixture・Fabric・配信スナップショットの接続差はアダプターで扱います。実環境との互換性は、同じ契約を用いて別途検証します。 [データ契約と Adapter #7](https://github.com/nuance-sudo/buri-hackathon/issues/7) · [実環境の統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14)

Loop Engineering の初期成果は、固定 fixture の人流 1 件を API 経由で地図（MapLibre GL JS の 2.5D 表現）に表示する E2E です。この検証を外部タイルや実クラウドの認証に依存させず、失敗の証跡から再現できるようにします。 [開発手順](../../AGENTS.md) · [最小垂直スライス #9](https://github.com/nuance-sudo/buri-hackathon/issues/9)

合成 fixture の Stage 1 を CI で実行し、AWS サービスの組み合わせは Stage 2 でローカル配備して確認します。これにより、アプリの検証は AWS Emulator の導入状況に依存せず、AWS 連携の問題は実環境を用意する前に調査できます。現行の Stage 3 では接続先と認証を明示的に切り替えて実 AWS を検証し、Stage 4 で会場端末を使って展示の操作と表示を確認します。 [検証の流れ](../loop-harness.md) · [実環境の統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14)

## 技術候補

2026-12-06 に、アプリ・分析 API・データ契約・ローカル Adapter・都市分析 Agent・AWS CDK の実装言語を TypeScript に決定しました。Microsoft Fabric の #8 ETL は Notebook の PySpark / Spark SQL で実装します。開発ツール層の Stage 1・Stage 2 ハーネスは既存の構成を使います。 [ADR 0003](0003-data-contract-and-local-adapter.md)

| 領域 | 検証対象 |
| --- | --- |
| AWS の実行・配信 | S3 / CloudFront、API Gateway / Lambda（Node.js）、AWS CDK（TypeScript） |
| AWS のローカル連携 | 公式 Emulator と公式 Skill。S3、Lambda、API Gateway、CDK 連携は操作ごとに確かめ、対応が不足する箇所は SAM CLI 等を評価する。 [公式ドキュメント](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-agent.html) · [スパイク #2](https://github.com/nuance-sudo/buri-hackathon/issues/2) |
| Fabric からの配信 | Data Factory または Notebook による収集、Notebook の PySpark / Spark SQL による変換、Parquet / GeoJSON のスナップショット。ライブ GraphQL は任意の連携方式 |
| アプリと開発時のデータアクセス | Node.js / React / Vite / TypeScript、MapLibre GL JS、`@duckdb/node-api` / Parquet / GeoJSON。 [ADR 0002](0002-map-rendering-and-visualization.md) |
| AI エージェント | Strands Agents TypeScript SDK、Bedrock、AgentCore Runtime / Dev、Mock LLM、JSON Schema ベースの Generative UI |

## データ契約

以下は Fabric の正規化済みデータ・分析結果、ローカル fixture、AWS 側の API・スナップショットに共通する論理契約です。列名・型・自然主キー・座標参照系は #7 の契約で定義しました。HTTP API の経路とエラー仕様は #9 で定義します。 [契約仕様](../data-contract.md) · [ADR 0003](0003-data-contract-and-local-adapter.md) [スキーマ #7](https://github.com/nuance-sudo/buri-hackathon/issues/7) · [API 契約 #9](https://github.com/nuance-sudo/buri-hackathon/issues/9)

| データ | 保持する意味 |
| --- | --- |
| 地点 | 観測地点・電停・会場を識別できる ID と位置情報を保持する。座標参照系を明示する |
| 観測通行量 | 地点と観測対象の時間区間ごとに値を扱う。取得元に方向の区分があれば保持する。計測された 0 と未計測を区別し、API では未計測を `null` で表す |
| 公共交通 | 電停・路線・予定便とダイヤの有効期間を関連付ける。予定便数は予定値として表示する |
| イベント・気象 | 開催場所と開催時刻の精度、気象の観測地点と観測時刻を保持する。人流との期間の重なりを確認して比較に用いる |
| 時刻と出典 | 日付、曜日、観測時刻の解釈は `Asia/Tokyo` に統一する。取得日時は観測時刻と別に記録する。原本・派生データを出典、取得日、データ版で追跡できるようにし、API・配信スナップショットからも参照できるようにする |
| データの区分 | 実測・予定・推計・行政計画・仮想シナリオ・合成 fixture の区分を保持し、利用者に分かるように示す |

定点観測は地点で数えた通行量を示します。個人の移動経路やユニーク人数の推定は禁止します。RIPPLE は比較条件と観測された差分を示し、因果効果の推定は対象外とします。 [RIPPLE #13](https://github.com/nuance-sudo/buri-hackathon/issues/13)

## 未確認事項

| 確認先 | 確認事項 |
| --- | --- |
| [人流 #4](https://github.com/nuance-sudo/buri-hackathon/issues/4) | CSV 実ファイル、期間（2023-02-25〜最新）、1 時間粒度、3 スキーマ系統、欠損・重複・通行方向、利用条件を確認済み。27 地点の WGS84 参照座標と精度区分を #7 で整備した。市公式ページ「28か所52台」と公開システムの 1 地点差は参考記録とする。 [調査記録](../ai-camera-pedestrian-data.md) · [参照座標](../../data/reference/README.md) |
| [GTFS・地図・建物 #5](https://github.com/nuance-sudo/buri-hackathon/issues/5) | GTFS の配布元・履歴、PLATEAU 富山市未公開、OSM 建物高さ・階数属性率 6.5%、建物・地理院タイルの利用条件を確認済み。地図表現は ADR 0002 で MapLibre GL JS ベースへ確定。AI カメラの参照座標マスタを #7 で整備した。地図基盤とオフライン E2E の実装は #10 で扱う。自前の軽量建物 GeoJSON は将来の切替候補。 [調査記録](../gtfs-map-buildings.md) · [ADR 0002](0002-map-rendering-and-visualization.md) · [プロトタイプ](../map-prototype.html) |
| [イベント・気象 #6](https://github.com/nuance-sudo/buri-hackathon/issues/6) | 3 件の公式開催情報を確認し、開催日・基準日候補の計 8 日で人流・気象庁・市内電車 GTFS の重なりを確認済み。気象庁の富山地方気象台を主ソースとし、イベントの公表日程は手動管理する。AI カメラサイトの気象 CSV の出所・再配布条件と気象条件を揃えた基準日は継続確認。 [調査記録](../events-weather-data.md) |
| [データ契約 #7](https://github.com/nuance-sudo/buri-hackathon/issues/7)・[実環境の統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14) | [ADR 0008](0008-aws-hackathon.md) により AWS 集計との型互換性、配信版の更新、リージョン・認証・CDK 構成に変更 |
| [都市分析 Agent #12](https://github.com/nuance-sudo/buri-hackathon/issues/12) | Strands / AgentCore の必要性と互換性、モデル、実環境での動作 |
| [まちナビ](https://github.com/nuance-sudo/machinavi)・[PULSE #10](https://github.com/nuance-sudo/buri-hackathon/issues/10)・[展示と記事 #15](https://github.com/nuance-sudo/buri-hackathon/issues/15) | 主催者による既存コードの流用可否、リポジトリの利用条件、イベント規約、提出期限、公開範囲 |

実データを採用する際は、取得・加工・公開・再配布の可否と必要な出典表示をソース単位で記録します。許可が確認できた範囲で実データを使い、検証用には合成 fixture を用意します。候補ソースと参考資料は引き継ぎを参照してください。 [HANDOFF.md](../../HANDOFF.md)
