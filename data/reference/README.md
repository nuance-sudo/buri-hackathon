# AI カメラ 27 地点の参照座標

[地点マスタ](toyama_ai_camera_locations.json) は公開システムの `01`〜`27`、計 52 台を対象にします。`location_id` は公開システムのカメラ ID です。`/db/` と `cam.js` の名称を別々に記録し、6 地点の表記差を保持します。座標は公式配置図の設置場所表示と公開地図・住所検索に基づく WGS84（`EPSG:4326`）参照点です。公式の緯度経度は未公開です。緯度・経度の桁数は測位精度を示しません。 [既存の地点調査](../../docs/ai-camera-pedestrian-data.md#観測地点と座標) · [市の利用条件](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html)

## 照合

1. 公式の `dp_x`・`dp_y` を保持し、公開システムの換算係数 `3.779528` で背景画像の原寸ピクセルに変換しました。平面上の公式マーカーと位置名を対にして読み取りました。 [地点設定](https://toyama-ai.com/toyama_aicamera/config/cam.js) · [配置図](https://toyama-ai.com/toyama_aicamera/images/map-all.webp) · [原寸換算係数](https://toyama-ai.com/toyama_aicamera/assets/common.js)
2. OpenStreetMap の道路接続点を公式配置図の同じ交差点と照合し、エリアごとに最小二乗のアフィン変換を求めました。エリア 1 は 11 点（奥田新町、牛島町西、富山駅北口、駅前中央など）、エリア 2 は 15 点（大手モール南側の曲がり角、西町、中央通り・周辺街路など）です。画像ピクセル、OSM ノード ID、入力緯度経度、係数は JSON の `calibration` に収録しています。係数は `[画像 x, 画像 y, 1]` に右から掛け、結果を経度、緯度の順に読みます。 [OSM 富山駅周辺](https://api.openstreetmap.org/api/0.6/map?bbox=137.208,36.698,137.219,36.707) · [OSM 中心商店街周辺](https://api.openstreetmap.org/api/0.6/map?bbox=137.209,36.687,137.222,36.694)
3. 施設名と通りの位置関係を見比べ、国土地理院住所検索、GTFS 39 電停、#6 の会場参照点で検算しました。`coordinateBasisNote` に各地点の照合内容を、`coordinateSourceUrl`・`coordinateSourceFetchedAt` に基準となる公開地図の出典と取得時刻を記録しました。旧店舗の入口や屋内・地下の高さは未確認です。 [国土地理院の市民プラザ住所検索](https://msearch.gsi.go.jp/address-search/AddressSearch?q=%E5%AF%8C%E5%B1%B1%E5%B8%82%E5%A4%A7%E6%89%8B%E7%94%BA6-14) · [GTFS stops.txt](../samples/chitetsu-tram-gtfs/stops.txt) · [#6 の会場参照点](../samples/toyama-events-weather/events_master.json)

公開 HTTP は `ToyamaPulseResearch/1.0 (+https://github.com/nuance-sudo/buri-hackathon/issues/7)` を送り、直列、各応答の後に 1.4 秒空けて取得しました。施設運営元サイトの TLS 検証エラーはそこで打ち切り、その施設は国土地理院の住所代表点と OSM の建物形状で照合しました。

出典は「富山市 AI カメラ人流データ」、© OpenStreetMap contributors、国土地理院です。OSM 由来の基準点と派生座標を利用する際は ODbL 1.0 の表示・継承条件を適用します。Stage 1 の合成分析ではこのマスタを読み込みません。マスタ自身の検査は同梱の代表点のみを用います。 [OSM の著作権とライセンス](https://www.openstreetmap.org/copyright) · [地理院地図の利用規約](https://maps.gsi.go.jp/help/termsofuse.html)

## 精度区分

| 区分 | 地点数 | 意味 |
| --- | ---: | --- |
| `building_front_reference` | 11 | 建物の該当面または入口側の代表点 |
| `station_reference` | 5 | 駅前広場、ロータリー、地下道出入口周辺の代表点 |
| `station_concourse_reference` | 2 | 駅構内の南側・南北自由通路。階層・個々の機器位置は未確認 |
| `landmark_reference` | 3 | 広場、商店街入口などの目印の代表点 |
| `approximate_street_block` | 6 | 旧店舗などの街区単位の代表点 |

## 空間検算

| 項目 | 結果 |
| --- | --- |
| 中心部の範囲 | 27 地点が設定範囲内（経度 137.209〜137.221、緯度 36.687〜36.708） |
| エリア 1（01〜13） | 経度 137.212498〜137.215360、緯度 36.699889〜36.706435 |
| エリア 2（14〜27） | 経度 137.211204〜137.219124、緯度 36.688437〜36.690464 |
| 南北の分離 | エリア 1 の南端はエリア 2 の北端より緯度 0.009425° 北（約 1.05 km） |
| 商店街の東西順 | 14〜22 の経度は `dp_x` の昇順と全件一致 |
| 基準点の変換残差 | エリア 1 は RMS 3.9 m・最大 8.8 m、エリア 2 は RMS 3.5 m・最大 8.3 m。基準点上の残差で、カメラ座標の実測誤差は未評価 |
| 07 富山駅構内（南北自由通路） | 最寄りの富山駅電停 45.4 m、#6 の駅代表点 77.5 m |
| 17 総曲輪フェリオ北西側 | 最寄りのグランドプラザ前電停 98.1 m、#6 の会場住所点 162.7 m、OSM の広場ポリゴン中心 79.1 m |
| 14 市民プラザ前 | 市民プラザ住所点 17.8 m、富山城址公園の #6 参照点 198.6 m、最寄りの大手モール電停 97.5 m |

距離は半径 6,371,008.8 m の Haversine 直線距離です。#6 のグランドプラザ住所点と広場ポリゴン中心は別の参照点なので、比較対象を区別して記録しています。 [グランドプラザの OSM ポリゴン](https://www.openstreetmap.org/way/220014128) · [オフライン検算](../../tests/reference-camera-master.test.ts)

## 富山市内電車の路線形状

[`toyama_tram_network.json`](toyama_tram_network.json) は、GTFSデータリポジトリ（AIGID）の富山地方鉄道 市内電車 GTFS `0abf15c1`（CC0 1.0）を加工した配信用の参照形状です。収録済みの GTFS 39 電停と `3001-1`〜`3006-1` の 6 shape を使用しています。 [GTFS の出典と利用条件](../../docs/gtfs-map-buildings.md#1-富山地方鉄道-市内電車-gtfs-の実測仕様) · [収録元プロトタイプ](../../docs/map-prototype.html)

共用軌道を東・西・環状・富山港線の 4 セクション、計 39 区間に整理し、環状線の分岐・合流点で接続しました。ダイヤ密度の本数参照には終点の隣接電停、中町片方向区間の荒町、オークスカナルパークホテル富山前をはさむ富山駅・インテック本社前を用います。系統表示用に元の 6 ポリラインを保持し、富山港線の環状線経由は国際会議場前の発車予定がある時間帯に点灯します。予定本数と対象日の GTFS 版は時別ダイヤから取得します。
