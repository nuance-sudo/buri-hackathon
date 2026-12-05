# GTFS・地図・建物データの実現性検証

富山地方鉄道の市内電車（路面電車）GTFS、過去のダイヤ履歴、背景地図、3D 建物データの収録状況と利用条件を 2026-12-05 に実測確認しました。第 1〜3 節に調査結果、第 4 節に採用した地図構成をまとめています。路線図・電停別予定本数・履歴タイムラインはオフライン閲覧用の HTML サマリーでも確認できます。 [Issue #5](https://github.com/nuance-sudo/buri-hackathon/issues/5) · [HTML サマリー](gtfs-map-buildings.html)

## 結論と採用方針

- **GTFS 配布元（重要変更）**: Issue 記載の旧 URL（`https://opendata.pref.toyama.jp/dataset/chitetsu_tram_gtfs`）は名前解決不能（NXDOMAIN）になっていました。現行の正規取得先は **GTFSデータリポジトリ（AIGID）** の `chitetsu/chitetsushinaidensha`（API: `https://api.gtfs-data.jp/v2/`、ライセンス **CC0 1.0**）です。
- **過去 GTFS の利用可否**: **利用可能**。`target_date` 指定で **2022-06-01 〜 2027-03-13** まで全 9 バージョンが隙間なくアーカイブされており、AI カメラ人流データの全期間（2023-02-25〜2026-12-04）を当時のダイヤでカバーできます。実際に 2025 年 GW には `R7.4.26 環状線増回`（751 便 vs 通常 723 便）の増便ダイヤが存在するため、**対象日の有効期間に一致する過去 GTFS を選択し、現在のダイヤを過去実績と混同しないルール**を採用します。
- **PLATEAU の収録状況**: 国土交通省 PLATEAU 公式公開一覧（`https://www.mlit.go.jp/plateau/open-data/`）で富山県内の公開自治体は **高岡市・射水市のみ** であり、**富山市は未公開**であることを実測確認しました。PLATEAU 非依存の構成を正式方針とします。
- **地図描画と背景地図（オンライン）**は **MapLibre GL JS の 2D / 斜め 2.5D 表示**を採用します。初期表示は暗めに調光した国土地理院のシームレス空中写真 `seamlessphoto` です。PMTiles のダークテーマと `BldA` の一律 10 m 押し出し、地理院淡色地図 `pale` を切替候補とします。簡易押し出しの高さは参考表示とします。
- **オフラインテスト用地図（Stage 1 / CI）**は外部タイル URL を持たないローカル空スタイルに、経緯度グリッド GeoJSON と匿名合成 fixture を重ねます。描画ライブラリもローカル配信し、外部通信をゼロにします。
- **可視化方針**は PLATEAU の収録状況、OSM の高さ・階数属性率 6.5%、プロトタイプでの比較を踏まえて確定しました。人流は数値付きのパルス波紋、路面電車は共用軌道上のダイヤ密度グローを既定とし、時間スライダーに 1 日推移のミニグラフとライブ計器 HUD を組み込みます。 [ADR 0002](adr/0002-map-rendering-and-visualization.md) · [地図プロトタイプ](map-prototype.html)

## 1. 富山地方鉄道 市内電車 GTFS の実測仕様

### 配布元とライセンス

| 項目 | 確認結果（2026-12-05 確認） |
| --- | --- |
| 旧 URL 確認 | `https://opendata.pref.toyama.jp/dataset/chitetsu_tram_gtfs` は DNS エラー（`Name or service not known`） |
| 採用配布元 | GTFSデータリポジトリ（AIGID） `organization_id=chitetsu`, `feed_id=chitetsushinaidensha` |
| メタデータ API | `https://api.gtfs-data.jp/v2/feeds?pref=16` / `https://api.gtfs-data.jp/v2/files?pref=16&target_date=YYYY-MM-DD` |
| 最新 ZIP（確認時） | `https://api.gtfs-data.jp/v2/organizations/chitetsu/feeds/chitetsushinaidensha/files/feed.zip?uid=0abf15c1-4fed-4f52-817a-79ca7a70cf20`（142,719 B） |
| ライセンス | **CC0 1.0**（パブリックドメイン相当、加工・公開・再配布可） |
| リアルタイム URL（参考） | `TripUpdates.pb` / `VehiclePositions.pb`（`gtfs-rt-files.buscatch.jp/toyama/chitetsu_tram/`）が存在。初期スコープの予定運行本数分析は静的 GTFS のみを使用 |

### 最新フィード（2026-03-14 改正）のテーブル構造

ZIP 内テキストファイルはすべて **UTF-8（BOM 付き）・CRLF** です。

| ファイル | 行数 | 主な列・実測結果 | 実装上の注意点 |
| --- | ---: | --- | --- |
| `agency.txt` | 1 | `agency_id=5230001002133`, `agency_timezone=Asia/Tokyo`, `agency_lang=ja` | `agency_name` 末尾に半角スペース（`'富山地方鉄道株式会社 '`）があるため `.strip()` 必須 |
| `feed_info.txt` | 1 | `feed_start_date=20260314`, `feed_end_date=20270313`, `feed_version=20260314_2026年03月14日（軌道2026年3月14日改正） その筋屋 1.664` | 有効期間の一次根拠として保持 |
| `calendar.txt` | 2 | `平日`（月〜金）、`土日祝`（土日）、期間 `20260314`〜`20270313` | 祝日の振替は `calendar_dates.txt` と結合して解決する |
| `calendar_dates.txt` | 36 | 国民の祝日 18 日分（各日 `平日` に `exception_type=2` 除外、`土日祝` に `exception_type=1` 追加） | 祝日を誤って平日ダイヤにしないよう必須適用 |
| `routes.txt` | 17 | `市内軌道線`（6 系統）、`環状線`（1 系統）、`富山港線（南富山）`（4 系統）、`富山港線（富山大学前）`（4 系統）、`富山港線（環状線）`（2 系統） | **全 17 行の `route_type` が `3`（バス）** になっている（GTFS-JP 変換ツールの仕様）。`route_type == 0`（路面電車）でフィルタすると全滅するため、系統フィルタに `route_type` を使わないこと |
| `stops.txt` | 39 | 全 39 電停（南富山駅前〜富山駅〜岩瀬浜・富山大学前・環状線）、`location_type=0`、`parent_station` 空、緯度 `36.670520`〜`36.761363`・経度 `137.191197`〜`137.234059`（WGS84） | 乗り場分割なし（1 電停 = 1 行）。中心部（富山駅・電鉄富山駅・エスタ前・西町・中町・グランドプラザ前・大手モール・国際会議場前・丸の内等）を網羅 |
| `trips.txt` | 723 | 平日 **379 便**・土日祝 **344 便**。723/723 便すべてに `shape_id` あり | 便数は**予定運行本数**であり、実運行実績・実乗客数ではない |
| `stop_times.txt` | 16,306 | 発車時刻 `05:28:00`〜`23:57:00`（24 時超えなし） | 1 時間ごとの電停別予定停車本数の算出元 |
| `shapes.txt` | 696 | 17 系統の軌道ポリライン（`shape_id` 17 本） | 3D 地図上の路面電車路線レイヤーにそのまま利用可能 |
| `translations.txt` | — | 電停名・系統名の多言語表記（2,814 B） | 必要に応じてラベル表示に利用可能 |

## 2. 過去 GTFS の履歴と「現在ダイヤと過去実績を混同しない」設計

`api.gtfs-data.jp/v2/files?pref=16&target_date=YYYY-MM-DD` を 2019 年〜2026 年にわたって調査した結果、**2022-06-01 以降**の全期間で過去アーカイブが取得可能でした。

| 確認した履歴バージョン（`from` .. `to`） | `uid`（先頭 8 文字） | 備考・確認結果 |
| --- | --- | --- |
| `2022-06-01` .. `2023-03-15` | `58990451` | AI カメラ開始日（2023-02-25）をカバー |
| `2023-03-16` .. `2024-03-15` | `80c25cef` | 2023 年春改正 |
| `2023-04-17` .. `2024-04-16` | `b6f2188c` | 2023 年 4 月更新 |
| `2024-04-15` .. `2025-04-14` | `5a23cc1a` | `R6.4.15改正 富山駅分断無`（平日 379 便 / 土日祝 344 便 / `stop_times` 16,312 行） |
| `2025-04-15` .. `2026-04-14` | `75ee0f89` | 2025 年春改正 |
| `2025-04-26` .. `2026-05-06` | `ddb62cb1` | **`R7.4.26 環状線増回`**（平日 393 便 / 土日祝 358 便、計 **751 便** = 通常より +28 便） |
| `2025-05-07` .. `2026-04-15` | `e0a9a1fd` | 増回終了後の通常ダイヤ復帰 |
| `2025-09-01` .. `2026-04-14` | `e1621ea0` | `R7.4.15改正 富山駅分断無`（平日 379 便 / 土日祝 344 便、計 723 便） |
| `2026-03-14` .. `2027-03-13` | `0abf15c1` | 現行最新（`軌道2026年3月14日改正`、平日 379 便 / 土日祝 344 便、計 723 便） |

### 混同防止ルール（Silver / Gold / API 契約）

1. **有効期間による厳密照合**: 分析対象日 `target_date` に対し、`feed_start_date <= target_date <= feed_end_date` を満たすアーカイブのうち **最新の `feed_start_date` を持つ版**（上位改正による上書き反映）を適用する。
2. **有効期間外への現在ダイヤ流用を禁止**: 対象日をカバーする GTFS 版が存在しない場合、現行ダイヤで代替せず `scheduled_trips = null`（データなし）を返す。
3. **「予定値」と版の明示**: API レスポンスと UI に `dataClassification: "scheduled"`（予定値）、`feed_version`、`feed_start_date`、`feed_end_date` を常に含め、「実運行本数・実乗客数ではない」旨を表示する。

## 3. 建物・背景地図データの収録範囲と利用条件

富山市中心部（富山駅〜総曲輪・西町、矩形 `36.683, 137.204` 〜 `36.706, 137.224`）を対象に各候補データを実測確認しました。

| データ候補 | 富山市中心部の収録状況（実測） | 高さ・階数属性 | ライセンス・利用条件 | 評価・位置付け |
| --- | --- | --- | --- | --- |
| **PLATEAU（国交省 3D 都市モデル）** | **未公開**（富山県内は高岡市・射水市のみ公開） | — | CC BY 4.0 等 | 前提にしない（将来公開時の拡張候補） |
| **OpenStreetMap（OSM）建物** | **7,954 棟**（Overpass API 実測） | `height`: **143 棟（1.8%）** / `building:levels`: **518 棟（6.5%）** / いずれかあり: **519 棟（6.5%）** | **ODbL**（`© OpenStreetMap contributors` 表示、派生 DB 公開時は ODbL 継承） | 街区形状は十分。93.5% は高さ未設定のため簡易押し出し前提 |
| **Cesium OSM Buildings** | OSM 建物データ由来のグローバル 3D Tiles | OSM と同等（高さ未設定建物はデフォルト高さで自動押し出し） | 基盤データは **ODbL**（`© OpenStreetMap contributors`）＋ Cesium ion 利用規約（商用/大規模利用時は有料プラン要確認、API トークン必要） | CesiumJS 不採用に伴い参考記録として保持 |
| **Overture Maps Buildings** | OSM＋衛星由来フットプリント統合（Parquet 公開） | `height` / `num_floors` 列あり（日本域の高さ属性は主に OSM 由来） | Buildings テーマは **ODbL**（`© Overture Maps Foundation`, `© OpenStreetMap contributors`） | Fabric / DuckDB で富山市中心部のみ GeoJSON 抽出する経路として有力 |
| **国土地理院 基盤地図情報（建築物の外周線 `BldL`/`BldA`）** | 富山市全域を高精度に収録 | 従来版は **2D のみ**（高さ・階数なし）。3 次元電子国土基本図の整備は順次拡大中 | 国土地理院コンテンツ利用規約（**CC BY 4.0 互換**、出典「国土地理院」＋加工時は加工明記） | 2D フットプリント精度は高いが高さがないため 3D 建物主ソースには不向き |
| **国土地理院 地理院タイル（`pale` / `std` / `seamlessphoto` / `experimental_bvmap`）** | 富山駅周辺 `z=15`/`16` で全 4 種 **HTTP 200** を実測確認 | —（背景地図） | 国土地理院コンテンツ利用規約（**CC BY 4.0 互換**、API キー不要、出典「国土地理院」常時表示） | **オンライン背景地図の第一候補**（淡色地図 `pale` は人流・路面電車の視認性が高い） |

## 4. PLATEAU 非依存の地図構成とオフラインテスト方針

第 3 節の比較表には調査時の候補評価を残しています。採用した構成は MapLibre GL JS を共通の描画エンジンとし、アダプターで背景地図を切り替えます。 [ADR 0002](adr/0002-map-rendering-and-visualization.md) · [地図プロトタイプ](map-prototype.html)

| 構成 | 背景地図と空間データ | 外部通信 |
| --- | --- | --- |
| **初期表示（開発・展示）** | 国土地理院シームレス空中写真 `seamlessphoto`（CC BY 4.0 互換、API キー不要）。`raster-brightness-max`・`raster-saturation`・`raster-contrast` による暗めの調光で人流と路面電車を強調する | 地理院タイル |
| **オンライン切替候補** | 国土地理院最適化ベクトルタイル `optimal_bvmap-v1.pmtiles` のダークテーマ（`BldA` を一律 10 m で簡易押し出し）、または地理院淡色地図 `pale` | PMTiles は約 16.9 GB の単一ファイルから HTTP Range Request で必要な範囲を取得。淡色地図は地理院タイルを取得 |
| **オフライン自動検証（Stage 1 / CI）** | 外部タイル URL のないローカル空スタイルに経緯度グリッド GeoJSON と匿名合成 fixture を重ねる。描画ライブラリもローカルで配信する。 [公共交通 fixture](../data/fixtures/synthetic/transit/README.md) · [簡易建物 3 棟](../data/fixtures/synthetic/transit/offline_buildings.geojson) | **ゼロ**（Playwright で外部リクエスト発生時に失敗させる） |
| **将来拡張** | MapLibre のスタイル URL 切替で Amazon Location Service Maps V2、または S3 / CloudFront 上の自前 PMTiles・建物 GeoJSON を利用できる構成とする | 選択した配信元 |

地理院データの出典と加工の有無を表示します。Stage 1 の地図 E2E は #10 でカメラ・時刻・画面サイズを固定して実装します。プロトタイプのグリッド表示は地図タイルを取得せず、描画ライブラリは起動時に CDN から読み込みます。 [PULSE #10](https://github.com/nuance-sudo/buri-hackathon/issues/10)

## 5. 実データサンプルと匿名合成テスト fixture の分離

| 用途 | 配置パス | 内容 | 自動テストからの参照 |
| --- | --- | --- | --- |
| 実 GTFS サンプル（CC0 原本抜粋） | [data/samples/chitetsu-tram-gtfs/](../data/samples/chitetsu-tram-gtfs/README.md) | 2026-03-14 改正の `agency` / `feed_info` / `calendar` / `calendar_dates` / `routes` / `stops`（計約 6 KB、出典 README 付き） | **禁止**（仕様確認・目視参照用） |
| 匿名合成テスト fixture（公共交通＋簡易 3D 建物） | [data/fixtures/synthetic/transit/](../data/fixtures/synthetic/transit/README.md) | 実データのクセ（`route_type=3`、祝日 `calendar_dates`、有効期間ガード）を再現した匿名合成 GTFS 一式＋オフライン 2.5D 建物 GeoJSON（3 パターン） | **許可**（Stage 1 pytest で検証） |

## 未確認事項と後続 Issue への引き継ぎ

- **地図基盤と TRAM の実装**は ADR 0002 の採用方針を引き継ぐ。#10 で MapLibre GL JS 基盤と外部通信ゼロの E2E を整備し、#11 で共用軌道の重複排除、対象日の実 GTFS に基づく予定運行本数（本/時）の表示、主要電停の本数・ミニバーを実装する。 [ADR 0002](adr/0002-map-rendering-and-visualization.md) · [PULSE #10](https://github.com/nuance-sudo/buri-hackathon/issues/10) · [TRAM #11](https://github.com/nuance-sudo/buri-hackathon/issues/11)

- **AI カメラ 27 地点の WGS84 参照座標マスタ（[#7](https://github.com/nuance-sudo/buri-hackathon/issues/7)）**: 路面電車の 39 電停は GTFS `stops.txt` に正確な `EPSG:4326` 座標がある一方、AI カメラ 27 地点には公式緯度経度がない。電停との距離・位置関係分析（[#11](https://github.com/nuance-sudo/buri-hackathon/issues/11)）に向け、設置場所名・公式配置図・OSM/地理院地図から 27 地点の参照座標テーブルを作成し精度区分を付与する。
- **自前の建物 GeoJSON は将来拡張候補**とする。採用を検討する際は、OSM / Overture からの切り出しサイズ、MapLibre GL JS での描画性能、ODbL の継承範囲と出典表示を確認する。
- **GTFS-RT（リアルタイム位置・遅延）の扱い（将来拡張）**: `buscatch.jp` の `.pb` 配信 URL を確認済み。初期スコープの TRAM は静的 GTFS 予定便数に集中し、リアルタイム表示は将来拡張候補とする。
