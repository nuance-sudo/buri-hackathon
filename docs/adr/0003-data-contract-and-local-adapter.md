# ADR 0003 — Lakehouse データ契約とローカル Adapter

- 状態　採用
- 対象　2026-12-06、Issue #7。人流・GTFS・イベント・気象の調査、および地図の決定を引き継ぐ。 [#7](https://github.com/nuance-sudo/buri-hackathon/issues/7) · [ADR 0001](0001-project-foundation.md) · [ADR 0002](0002-map-rendering-and-visualization.md)

## 決定

- Bronze は原本と取得台帳を保存する。Silver 8・Gold 4 テーブルを Python レジストリに定義し、DuckDB・Parquet・Fabric Spark/Delta の列型と自然主キーを管理する。人流の Silver は時枠単位の横持ちとし、各指標の自然キーは時枠キーと指標名で一意にする。年月日・曜日は JST。日内の時刻と UTC 調整済みの時点を区別する。
- ローカルは DuckDB を単一の分析用依存とし、Parquet を直接読む。日次の取り込みは重複を除き、衝突のある原本版を明示的に解決する。Parquet は固定入力から生成し、行順・時刻・型・版を固定してハッシュを保存する。
- Fabric は出力対象の Delta 版と Spark スキーマをマニフェストに記載し、Parquet エクスポートを `AnalyticsRepository` の別実装から読む。Stage 1 では合成出力をマルチパートに分けて差分検知を試験する。テーブルの行数・ハッシュ、全行の自然キーと型、DNS やクラウド認証に依存しない API 相当の応答を検査する。
- 27 カメラの座標は公式配置図のマーカーを公開地図の道路接続点に対応付け、エリア別に変換する。出典・取得日時・精度区分を別マスタに保持し、実データの参照マスタは合成入力から分離する。 [地点の照合](../../data/reference/README.md)

## 採用しなかった案

| 案 | 判断した理由 |
| --- | --- |
| Parquet を Git 管理 | テキスト入力と再生成手順があれば、版間の意味の差や原本のエンコーディングをレビューできる |
| PyArrow や Spark を Stage 1 に含める | DuckDB で加工、Parquet の物理検査、問い合わせをカバーできる |
| Delta ログのライブ追跡 | Stage 1 では、固定した版を認証なしで繰り返し検査できる明示的な出力を採用する |
| 欠測を 0 に埋める・補助気象で置き換える | 集計の母数と解釈が変わり、出所や品質を区別できなくなる |
| 描画座標を緯度経度として使用 | 座標単位が異なる。地物との対応と精度区分が必要 |

## 後続 Issue と未確認事項

| Issue | 引き継ぎ |
| --- | --- |
| [#8 Fabric パイプライン](https://github.com/nuance-sudo/buri-hackathon/issues/8) | 同じ自然キーで Delta MERGE を実装し、取得台帳・祝日版・原本ハッシュと公開条件を保存する。気象庁の CSV オプション、実ファイルの改版と障害範囲、補助配信の出所と利用条件を確認する。Delta から独立に生成した出力で、Spark の日時・配列・NULL 設定を検証する |
| [#9 AWS 分析 API](https://github.com/nuance-sudo/buri-hackathon/issues/9) | `list_locations` と `get_pedestrian_counts` のモデルを接続し、HTTP エラー・パラメーター検証・S3 上の版切替と E2E を定義する |
| [#10 PULSE](https://github.com/nuance-sudo/buri-hackathon/issues/10) | 参照地点の精度、観測欠測、品質、中核時間、出典を地図・タイムラインに表示する |
| [#11 TRAM](https://github.com/nuance-sudo/buri-hackathon/issues/11) | 空間マートの `stop_location_id` に対象日の予定便数を結合し、直線距離と実徒歩圏を区別して表示する。フィード切替日の 24 時超えが実入力で見つかった場合は、複数ソースの版の持ち方を決める |
| [#13 RIPPLE](https://github.com/nuance-sudo/buri-hackathon/issues/13) | 気温・日照・降水・祝日・周辺催事・交通規制も使って基準日を選び、時間枠とサンプル数を明示する。v1 の各セッションは基準日候補 1 件を保持する |
| [#14 実環境統合](https://github.com/nuance-sudo/buri-hackathon/issues/14) | Fabric 容量・認証・配信方式と AWS 側設定を確定し、実出力のローカル比較と版切替・ネットワーク不調時の運用を検証する |

現地の機器位置・階層、公開システムと市案内にある地点数の差、OneLake の実ファイルおよび AWS 実環境は未確認です。 [データ契約と実行手順](../data-contract.md)
