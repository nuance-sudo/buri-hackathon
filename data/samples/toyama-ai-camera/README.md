# 富山市 AI カメラ人流データ 実データサンプル

このディレクトリには、スキーマ確認・仕様検証のための**実データサンプル**を原本のまま保存します。自動テスト（Stage 1 / CI）はこのディレクトリを参照しません。自動検証には [合成テスト fixture](../../fixtures/synthetic/pedestrian/README.md) を使用します。

## 出典・利用条件

- **出典**: 富山市「AIカメラを活用した人流データの計測について」 / 富山市AIカメラシステム
- **公式案内ページ**: https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html
- **データ提供元**: https://toyama-ai.com/toyama_aicamera/
- **取得日**: 2026-12-05
- **利用条件**: 富山市公式ページの「データ利用上の注意点」に基づき、出典（富山市のデータを利用している旨）を表示して利用・改変しています。測定・集計の完全性・正確性・有用性は保証されません。詳細は [実現性検証記録](../../../docs/ai-camera-pedestrian-data.md#出典と利用条件) を参照してください。

## 収録ファイル

| ファイル | 取得元 URL | 文字コード / 改行 | 確認対象のスキーマ・特性 |
| --- | --- | --- | --- |
| `01_20250501.csv` | `https://toyama-ai.com/toyama_aicamera/csv/01/2025/05/01_20250501.csv` | CP932 / CRLF | 標準 16 指標（人流・年代・性別・滞留時間）、顔検出未分類による属性合計との差 |
| `06_20250501.csv` | `https://toyama-ai.com/toyama_aicamera/csv/06/2025/05/06_20250501.csv` | CP932 / CRLF | 駅構内 10 指標（属性なし・東西南北 4 方向）、4 方向合計 = 通行人数 |
| `08_20250501.csv` | `https://toyama-ai.com/toyama_aicamera/csv/08/2025/05/08_20250501.csv` | CP932 / CRLF | 地下道 22 指標（標準 16 指標 + 南北 2 方向 + EV 乗降 + 階段上下） |
| `19_20231125.csv` | `https://toyama-ai.com/toyama_aicamera/csv/19/2023/11/19_20231125.csv` | CP932 / CRLF | 機器トラブル期間の全ゼロ記録、`0:00` 形式ヘッダー、末尾の `【お知らせ】` 注記行 |
| `db_day_07_20250501_20250502.csv` | `https://toyama-ai.com/toyama_aicamera/db/?search=1&mode=day&date_from=2025-05-01&date_to=2025-05-02&camera_id=07` | UTF-8 BOM / LF | `/db/` 日次出力（`5:00`〜`23:00` 列と 24 時間 `Total` の差、属性未対応地点の `0` 出力） |
