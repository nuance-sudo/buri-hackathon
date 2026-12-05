# 人流データ 匿名合成テスト fixture

このディレクトリには、自動テスト・ローカル検証用の**決定的な匿名合成 fixture** を保存します。実カメラの観測値や実地点の正確な設置座標は含みません。実データの原本サンプルは [data/samples/toyama-ai-camera](../../../samples/toyama-ai-camera/README.md) に分離しています。

## 設計方針

- データ区分はすべて `synthetic_fixture` として扱い、実測値と混同しません。
- 時刻解釈は `Asia/Tokyo`、座標参照系は `EPSG:4326`（合成座標）に統一します。
- 富山市 AI カメラ実データの調査（[実現性検証記録](../../../../docs/ai-camera-pedestrian-data.md)）で確認した文字コード・改行・3 種のスキーマ・表記揺れ・異常ケースを再現し、外部通信なしでパーサーや変換処理を検証できるようにします。

## 収録ファイル

| ファイル | 文字コード / 改行 | 検証する仕様・エッジケース |
| --- | --- | --- |
| `cameras.json` | UTF-8 / LF | 匿名地点 `SYN_01`〜`SYN_03` の合成マスタ定義（`dataClassification: synthetic_fixture`） |
| `daily_standard.csv` | CP932 / CRLF | 標準 16 指標、全角 `１` を含む滞留時間ラベル、00:00〜04:00 の境界カウント、属性未分類（性別計 < 通行人数）、計測値 `0` |
| `daily_directional_4way.csv` | CP932 / CRLF | 駅構内型 10 指標（年代・性別なし、東西南北 4 方向合計 = 通行人数） |
| `daily_underpass_6part.csv` | CP932 / CRLF | 地下道型 22 指標（標準 16 指標 + 南北 + EV 乗降 + 階段上下の 6 区分合計 = 通行人数） |
| `daily_outage_notice.csv` | CP932 / CRLF | 非ゼロ埋め時刻ヘッダー（`0:00`〜`23:00`）、全ゼロ記録、末尾の `【お知らせ】` 注記行 |
| `db_export_day.csv` | UTF-8 BOM / LF | `/db/` 日次出力形式、`5:00`〜`23:00` の合計と 24 時間 `Total` の差、全ゼロ日 |

Stage 1 の画面ハーネス用 fixture（最小 3 地点・正数 / ゼロ / `null` の区別）は引き続き [tools/loop/fixture.json](../../../../tools/loop/fixture.json) に置きます。
