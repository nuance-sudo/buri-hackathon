# 公共交通（GTFS）・オフライン簡易 3D 建物 匿名合成テスト fixture

このディレクトリには、自動テスト・ローカル検証（Stage 1 / CI）用の**決定的な匿名合成 fixture** を保存します。実事業者の実ダイヤや実建物属性は含みません。実 GTFS の参照サンプルは [data/samples/chitetsu-tram-gtfs](../../../samples/chitetsu-tram-gtfs/README.md) に分離しています。

## 設計方針

- データ区分はすべて `synthetic_fixture` として扱い、実データと混同しません。
- 座標参照系は `EPSG:4326`、時刻解釈は `Asia/Tokyo` に統一します。
- [GTFS・地図・建物データ調査記録](../../../../docs/gtfs-map-buildings.md) で確認した実データの特性（`route_type=3`、`calendar_dates.txt` による祝日振替、有効期間外の現在ダイヤ流用禁止、建物高さの 3 パターン解決）を外部通信なしで自動検証できるようにします。

## 収録ファイル

| パス | 内容・検証対象 |
| --- | --- |
| `gtfs/*.txt` | 匿名 3 電停（`SYN_S01`〜`SYN_S03`）・2 系統（`route_type=3`）・6 便・18 停車行・2 シェイプ・祝日振替 1 日分の合成 GTFS 一式（有効期間 `20260401`〜`20270331`） |
| `offline_buildings.geojson` | PLATEAU 非依存のオフライン 2.5D 押し出しテスト用 3 棟（`explicit_height` / `estimated_from_levels` / `default_fallback` の 3 ケース） |
