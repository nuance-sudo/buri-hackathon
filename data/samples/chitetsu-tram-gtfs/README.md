# 富山地方鉄道 市内電車 GTFS 実データサンプル（抜粋）

このディレクトリには、スキーマ確認・仕様検証のための**実 GTFS サンプル（軽量テーブル 6 ファイル抜粋）**を保存します。自動テスト（Stage 1 / CI）はこのディレクトリを参照しません。自動検証には [匿名合成テスト fixture](../../fixtures/synthetic/transit/README.md) を使用します。

## 出典・ライセンス

- **提供事業者**: 富山地方鉄道株式会社（https://www.chitetsu.co.jp/）
- **取得元**: GTFSデータリポジトリ（AIGID） `chitetsu/chitetsushinaidensha`
- **取得 URL**: `https://api.gtfs-data.jp/v2/organizations/chitetsu/feeds/chitetsushinaidensha/files/feed.zip?uid=0abf15c1-4fed-4f52-817a-79ca7a70cf20`
- **ライセンス**: **CC0 1.0**（https://creativecommons.org/publicdomain/zero/1.0/deed.ja）
- **取得日**: 2026-12-05
- **原本形式の補足**: 配布 ZIP 内のテキストは UTF-8（BOM 付き）・CRLF です。ここでは Git 差分検査のため LF・BOM なし UTF-8 で抜粋保存し、大容量の `stop_times.txt`（1.8 MB）や `trips.txt` / `shapes.txt` / `translations.txt` は省略しています。詳細は [実現性検証記録](../../../docs/gtfs-map-buildings.md) を参照してください。

## 収録ファイル

| ファイル | 内容 |
| --- | --- |
| `agency.txt` | 事業者情報（`Asia/Tokyo`、`agency_name` 末尾スペースの再現確認） |
| `feed_info.txt` | 版情報・有効期間（`20260314`〜`20270313`） |
| `calendar.txt` | 平日・土日祝の 2 サービス区分 |
| `calendar_dates.txt` | 祝日 18 日分の振替（`exception_type=1/2`） |
| `routes.txt` | 17 系統（全行 `route_type=3` となる GTFS-JP 特性） |
| `stops.txt` | 全 39 電停の WGS84 座標 |
