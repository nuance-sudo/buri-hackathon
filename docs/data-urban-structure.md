# 都市構造データの台帳と地点別集計

2026-12-07 に確認。富山市の AI カメラ 27 地点について、Overture Maps の店舗・施設と道路、令和 3 年度道路交通センサス、市営駐車場 4 施設を結合した。下表の POI と道路は地図の掲載データ、センサスは 2021 年度秋季の観測・推定、市営駐車場は 2024 年度の入庫台数。 [Issue #33](https://github.com/nuance-sudo/buri-hackathon/issues/33) · [ADR 0007](adr/0007-urban-structure-static-features.md)

## 候補比較台帳

採用範囲は、商用利用に事前の相談・許可・通知が不要な公開ダウンロードと、公表された事実の手動転記。個人情報を含む項目は入力に取り込まない。表の「照合」は地図・公表データとの照合結果を指し、現地踏査による網羅性は未測定。 [Zenn Microsoft Fabric コンテスト利用条件](https://zenn.dev/contests/microsoft-fabric-2026)

| 候補 | 取得・版と富山での確認 | 利用条件・採否 |
| --- | --- | --- |
| Overture Places | 認証不要の公開 S3 GeoParquet。STAC 最新 `2026-11-18.0`（schema v2.0.0）を固定。中心部 bbox の採用カテゴリは 3,372 件、圏内掲載 27/27 地点（250 m、500 m とも）。 | 採用。CDLA-Permissive-2.0、Apache-2.0、CC0-1.0 のデータを確認。商用利用可。連絡先、住所、名称、SNS、提供元のレコード ID は保存対象外。 [リリース](https://docs.overturemaps.org/release-calendar/) · [STAC](https://stac.overturemaps.org/2026-11-18.0/catalog.json) · [出典とライセンス](https://docs.overturemaps.org/attribution/) |
| Overture Transportation | Places と同版。bbox と交差する `road` 9,072 セグメント、圏内掲載 27/27 地点（両半径）。 | 採用。ODbL 1.0 は商用利用可。公開時の表示・派生 DB の条件を下記に記録。 [出典とライセンス](https://docs.overturemaps.org/attribution/) · [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
| 道路交通センサス | 国土交通省の認証不要 CSV。令和 3 年度（2021 年度）調査、2023-06-30 公表。富山市 635 基本区間のうち 12 区間を座標照合、うち 3 区間が同一基本区間で観測。 | 採用。国交省サイトの PDL 1.0 に従い国土交通省・調査年・加工主体を表示。区間代表点は出典付きの独自作成。 [公表記録](https://www.mlit.go.jp/report/press/road01_hh_001673.html) · [国交省利用条件](https://www.mlit.go.jp/link.html) · [PDL 1.0](https://www.digital.go.jp/resources/open_data/public_data_license_v1.0) |
| 富山市営駐車場 | 認証不要。令和 6 年度（2024 年度）決算の 4 施設、365 営業日、1,306 台収容、473,475 台利用。圏内 250 m は 19/27 地点、500 m は 26/27 地点。 | 公表された事実の転記と集計を採用。市の PDF・掲載図表には市サイトの著作権表示がある。決算 PDF を市オープンデータの CC BY 対象とみなさず、PDF や図表画像は再配布対象外。 [決算審査 p.63](https://www.city.toyama.lg.jp/_res/projects/default_project/_page_/001/007/232/r6ippantokkai.pdf#page=63) · [公式施設案内](https://www.city.toyama.lg.jp/shisei/shisetsu/1011072/1011073/1018337/1018357.html) · [市サイト利用条件](https://www.city.toyama.lg.jp/about/1002990.html) · [オープンデータ利用規約](https://opdt.city.toyama.lg.jp/pages/terms) |
| OSM 単独 | 中部の公開 PBF・GPKG は認証不要の更新版。#5 で富山の建物を確認済み。#33 の POI・道路件数は未計測、採用版なし。 | 商用利用可の ODbL 1.0。データクレジットと派生 DB の条件あり。公開 PBF の提供元は投稿者識別メタデータを除去しているが、タグの個人情報は別途確認が必要。道路の重複とライセンス管理を避けるため単独レイヤーは見送り。 [ライセンス](https://www.openstreetmap.org/copyright) · [中部抽出](https://download.geofabrik.de/asia/japan/chubu/index.html) · [#5 の建物調査](gtfs-map-buildings.md) |
| 国土数値情報 A29 用途地域 | 富山県版 2019 年 `A29-19_16_GML.zip` と 2011 年版の認証不要ダウンロードを確認。地点別の重なりは未計測。新しい都市計画決定情報 A55 は別レイヤー。 | 保留。旧 A29 は CC BY 4.0（一部制限）の案内があり、富山市の版別例外と更新時点を確認してから検討する。 [A29](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-A29-2019.html) · [国土数値情報の区分](https://nlftp.mlit.go.jp/ksj/) · [A55](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-A55-2024.html) |
| 国土数値情報 L01 地価公示 | 富山県 2026 年 `L01-26_16_GML.zip` は認証不要の公式ダウンロード。各年 1 月 1 日時点の標準地の点データ。地点別の近傍標準地は未計測。 | 候補。国土数値情報の地価公示は CC BY 4.0 表示。商用利用可能な候補だが、標準地の標本密度と公開日の確認を後続に回す。 [L01](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-L01-2026.html) · [国土数値情報の区分](https://nlftp.mlit.go.jp/ksj/) |
| Overture Buildings | `2026-11-18.0` の STAC で bbox に重なる公開 S3 ファイル 1 個を確認。認証不要、中心部の棟数・建物高カバレッジは未計測。 | データテーマは商用可の ODbL。提供元別出典・権利はテーマ台帳を参照。今回の三種に含めず、取得は見送り。 [STAC](https://stac.overturemaps.org/2026-11-18.0/catalog.json) · [出典とライセンス](https://docs.overturemaps.org/attribution/) |
| 不動産情報ライブラリ API | API 利用申請、審査、キーが必要。R7 用途地域などデータセット単位で版が異なる。富山の抽出・版・カバレッジは未確認。 | 保留。認証と個別コンテンツの商用・公開条件に未確認事項があり、実装・公開対象外。 [API 利用申請](https://www.reinfolib.mlit.go.jp/api/request/) · [コンテンツ別条件](https://www.reinfolib.mlit.go.jp/help/contents/) |
| ETC2.0 プローブ | 対象外。取得・認証・版・網羅性の確認は今回省略。 | 利用者判断で除外。調査、問い合わせ、取得、特徴量化、予測実験、公開を実施範囲から外す。 [除外決定](https://github.com/nuance-sudo/buri-hackathon/issues/33#issuecomment-7470188957) |
| 常時観測交通量 API #38 | アイデア保留。中心街の観測点が少ないという Issue の調査記録があり、版・認証・網羅性の追加確認は保留。 | 採否の再判定を行わず、#33 の入力から除外。 [#38](https://github.com/nuance-sudo/buri-hackathon/issues/38) |
| OneLake Shortcut | 接続先・認証・Fabric 側の接続を #14 で検証する。 | 取得経路の候補。元データの出典とライセンスは接続方式にかかわらず出典単位で管理する。 [#14](https://github.com/nuance-sudo/buri-hackathon/issues/14) |

## 取得と加工

### Overture Maps

固定 bbox は WGS84 で西 137.19、南 36.67、東 137.24、北 36.72。27 地点の 500 m 円と 15 m の近接重複判定域を内包する。STAC の `collections.parquet` で重なる Places と Transportation の対象 S3 ファイルを各 1 個に絞り、DuckDB の `httpfs` と `spatial` で HTTP Range GET、Parquet の bbox 条件、ジオメトリ交差判定を使う。抽出は圏内で長さを算出できるよう、bbox と交差する道路フィーチャーの元の線形状を保持する。実データの取得処理のみ専用接続で拡張をロードする。 [取得実装](../src/static-features/urban-structure/overture.ts) · [STAC リリース](https://stac.overturemaps.org/2026-11-18.0/catalog.json)

Places は公開施設のカテゴリに絞った。抽出時点で飲食 1,800、小売 800、公共・文化 377、その他（交通施設・宿泊・スポーツ施設等）395。分類には `basic_category` と `taxonomy` を使い、恒久閉鎖、カテゴリ不明、採用カテゴリ外を除く。名称は SQL 内で NFC・小文字・空白を正規化し、抽出内で同名行を照合する番号に置き換える。信頼度の高い順、同値なら ID 順で、同一 ID と同名・同分類の 15 m 以内の重複を除く。圏内の除去件数を別列で出す。同名別店舗の誤結合や、多言語別表記による過小除去の余地がある。全 3,372 点に `confidence` があり、範囲は 0.0483〜0.99999。信頼度は POI の裏付けの度合いで、座標誤差の距離や現地測量の精度は公表値から確定できない。 [Places ガイド](https://docs.overturemaps.org/guides/places/)

Transportation は `subtype = road` を集計し、`footway`・`pedestrian`・`path`・`steps` を歩行者系の分類とした。Geometry の各線分を観測地点中心の WGS84 接平面で円クリッピングし、円内長を合計する。道路密度は km/km²。クラス別延長で主要道路種別を比較できる。歩道が道路と別線で表現される場合は両方を数える。歩行者系比率は分類された線の長さに基づき、物理道路の歩道設置率や歩行者通行の可否とは異なる。 [Transportation スキーマ](https://docs.overturemaps.org/schema/reference/transportation/segment/)

Places の抽出は元の提供元とライセンスを列に残す。CDLA-Permissive-2.0 のデータを共有する際は契約本文またはリンクを付す。Apache-2.0 は該当データの再配布時にライセンス・必要な通知を保持し、加工を明示する。CC0 は継承条件を課さない。Places の出典は Overture Maps Foundation と各提供元。 [CDLA-Permissive-2.0](https://cdla.dev/permissive-2-0/) · [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) · [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) · [Overture の出典](https://docs.overturemaps.org/attribution/)

Transportation の区分は **© OpenStreetMap contributors, Overture Maps Foundation（ODbL 1.0）**。このページの道路延長は TOYAMA PULSE による集計。ODbL 4.3 は公開する Produced Work に出典を求める。4.4 と 4.6 により派生 DB を公開利用する場合は、同種ライセンスと、派生 DB または変更内容・変更方法を機械可読で取得できる手段が必要になる。元の道路データを保持する抽出と、Places の抽出は別パスとする。統合 Parquet/JSON の外部配布はライセンス判定と公開方法の確認後に行う。公開 S3 の固定版は保持期限があるため、上流リンクだけで長期再現性を保証できない。 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) · [Overture の版保持方針](https://docs.overturemaps.org/release-calendar/)

### 令和 3 年度 道路交通センサス

出典は国土交通省「令和 3 年度全国道路・街路交通情勢調査 一般交通量調査」。TOYAMA PULSE が富山県の CP932 CSV を抽出・加工した。公式ダウンロードを TOYAMA PULSE の User-Agent で直列に要求し、2 秒以上空けた。原本、取得日時、HTTP 更新日時、サイズ、SHA-256 を `.artifacts/issue-33/bronze/road-census/` に保存した。CSV の HTTP 更新日時と調査年は別に記録する。 [箇所別基本表](https://www.mlit.go.jp/road/census/r3/data/csv/kasyo16.csv) · [時間帯別交通量表](https://www.mlit.go.jp/road/census/r3/data/csv/zkntrf16.csv) · [説明資料](https://www.mlit.go.jp/road/census/r3/data/pdf/kasyorep.pdf)

| ファイル | SHA-256 |
| --- | --- |
| `kasyo16.csv` | `051adcf16741663bf37662b1fa7e42241439e918246676df8af4d9465c091f29` |
| `zkntrf16.csv` | `598a45bf2dfc6a7727be2849fc6f51199737592390e2bd797e5a73e44699abef` |

富山市（`16201`）の 635 区間のうち、原表の上下観測コードが両方 1 の基本区間は 178、両方 2 は 440、空欄は 17。コード 1 の値は別の基本区間から転用される場合がある。区間内の実観測として数える条件は、方向別コード 1、観測地点の基本区間番号が当該区間と一致、個別調査活用フラグ 0、観測日欄が 2021 年。中央部の道路名、接続先、区間長、観測地名を国土地理院の標準地図と地方整備局の位置図で照合し、参照点を 12 区間に付与した。精度は街区代表点。623 区間は未照合で、市全体および 27 地点圏内の完全な区間母集団は求めていない。 [区間参照マスタ](../data/reference/toyama_road_census_r3_central.json) · [地図を成果品としない場合の利用手続](https://service.gsi.go.jp/onestop/navi/nav5-1/)

最寄り参照点の昼間 12 時間・24 時間交通量、混雑度、車線数、道路部・歩道代表幅員、軌道有無を保持する。時間帯別表は都道府県指定市コード＋調査単位区間番号で結び、上下方向と小型・大型の 4 系列がそろう時刻を合計する。時間帯別の欠測は `null` とし、昼間の合計を基本表と照合する。昼間ピークは 7–18 時台の最大値（同数なら早い時刻）。最寄りの交通量とピークは品質列で `r3_local_observed`、`r3_observed_elsewhere`、`not_r3_observed`、公表値欠測を区別する。12 時間観測の区間でも 24 時間交通量は公表されるため、観測時間数を別列に保持する。2026 年の交通量への時点換算は行わない。

### 富山市営駐車場

指定されていた旧 URL は取得時に 404。市の監査ページが案内する現行 PDF で p.63（印刷頁 58）を照合し、営業日数と 4 施設の公表値を転記した。案内図の住所と市の施設マーカーを合わせて WGS84 の住所参照点とした。桜町 164,680、富山駅北 159,383、総曲輪 94,930（うちバス 401）、城址公園 54,482、合計 473,475 台（うちバス 3,354）。利用率はバスを除く利用台数を、バスを除く収容台数×365 日で割り、百分率で示した値。 [市の監査ページ](https://www.city.toyama.lg.jp/shisei/kansa/1007232.html) · [決算 PDF p.63](https://www.city.toyama.lg.jp/_res/projects/default_project/_page_/001/007/232/r6ippantokkai.pdf#page=63) · [駐車場マスタ](../data/reference/toyama_municipal_parking_r6.json)

## 27 地点の照合結果

半径別の値は 250 m／500 m の順。センサスは照合済み代表点数・そのうち同じ基本区間で実測した数。最寄り距離は半径によらず、照合した参照点全体から求めた。道路と距離は整数 m に丸めた。円の境界判定には丸める前の値を使う。駐車場は施設数・収容台数・年間利用台数の順。

| 半径 | POI 掲載 | 道路掲載 | センサス照合 | センサス区間内観測 | 市営駐車場 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 250 m | 27/27 | 27/27 | 10/27 | 0/27 | 19/27 |
| 500 m | 27/27 | 27/27 | 14/27 | 3/27 | 26/27 |

全 27 地点で最寄り参照点を得た。最寄りの時間帯別交通量は 23 地点が推定、4 地点が別区間の観測値の転用で、いずれも公表値から昼間ピークを算出できた。圏内に実測参照点がある 3 地点でも、最寄り参照点は別の区間だった。

| 地点 | POI | 道路 m | センサス照合・区間内観測 | 最寄り参照点 m | 市営駐車場（施設数・収容・利用） | 最寄り駐車場 m |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 01 親水広場 | 34 / 121 | 9264 / 33099 | 0・0 / 0・0 | 1194 | 0・0・0 / 1・517・159,383 | 483 |
| 02 アーバンプレイス前 | 92 / 479 | 9988 / 34753 | 0・0 / 0・0 | 866 | 1・517・159,383 / 1・517・159,383 | 188 |
| 03 富山駅北口(西側) | 164 / 614 | 9653 / 35344 | 0・0 / 0・0 | 819 | 1・517・159,383 / 2・808・324,063 | 114 |
| 04 富山駅北口(中央) | 218 / 649 | 9782 / 36218 | 0・0 / 0・0 | 768 | 1・517・159,383 / 2・808・324,063 | 133 |
| 05 富山駅北口(東側) | 232 / 665 | 9070 / 35689 | 0・0 / 0・0 | 709 | 1・517・159,383 / 2・808・324,063 | 208 |
| 06 富山駅構内(南側) | 303 / 794 | 10808 / 37866 | 0・0 / 0・0 | 698 | 1・517・159,383 / 2・808・324,063 | 161 |
| 07 富山駅構内(南北自由通路) | 246 / 714 | 10308 / 37435 | 0・0 / 0・0 | 738 | 1・517・159,383 / 2・808・324,063 | 126 |
| 08 富山駅地下道南口 | 357 / 819 | 10458 / 36941 | 0・0 / 0・0 | 621 | 2・808・324,063 / 2・808・324,063 | 244 |
| 09 富山駅南口ロータリー西側(マルート前) | 345 / 799 | 11298 / 37796 | 0・0 / 0・0 | 705 | 1・517・159,383 / 2・808・324,063 | 163 |
| 10 富山駅南口ロータリー西側(ロータリー横) | 407 / 818 | 11412 / 38211 | 0・0 / 0・0 | 662 | 2・808・324,063 / 2・808・324,063 | 204 |
| 11 マリエ富山西側 | 456 / 835 | 10439 / 37481 | 0・0 / 0・0 | 573 | 1・291・164,680 / 2・808・324,063 | 197 |
| 12 CICビル東側 | 497 / 838 | 11433 / 39146 | 0・0 / 0・0 | 582 | 1・291・164,680 / 2・808・324,063 | 120 |
| 13 パティオさくら前 | 505 / 845 | 10724 / 38367 | 0・0 / 0・0 | 517 | 1・291・164,680 / 2・808・324,063 | 128 |
| 14 市民プラザ前（東西歩道前） | 228 / 685 | 9664 / 37547 | 1・0 / 4・1 | 215 | 1・397・94,930 / 2・498・149,412 | 195 |
| 15 NPC駐車場前 | 283 / 720 | 9542 / 37033 | 0・0 / 4・1 | 266 | 1・397・94,930 / 2・498・149,412 | 168 |
| 16 ユウタウン総曲輪駐車場入口前 | 296 / 701 | 9015 / 36543 | 0・0 / 4・1 | 302 | 1・397・94,930 / 2・498・149,412 | 195 |
| 17 総曲輪フェリオ北西側 | 355 / 765 | 9272 / 35482 | 0・0 / 4・0 | 250 | 1・397・94,930 / 2・498・149,412 | 156 |
| 18 エルサカエ前 | 368 / 786 | 9659 / 34880 | 2・0 / 6・0 | 182 | 1・397・94,930 / 2・498・149,412 | 167 |
| 19 SOGAWA BASE（旧富山西武）南側 | 346 / 791 | 8168 / 33550 | 1・0 / 5・0 | 84 | 1・397・94,930 / 2・498・149,412 | 245 |
| 20 中央通り西口 | 282 / 771 | 7886 / 33710 | 1・0 / 5・0 | 83 | 0・0・0 / 1・397・94,930 | 312 |
| 21 北陸銀行本店北側 | 187 / 686 | 7258 / 32830 | 2・0 / 5・0 | 151 | 0・0・0 / 1・397・94,930 | 404 |
| 22 旧P.O.BOX前 | 112 / 459 | 6790 / 32578 | 1・0 / 3・0 | 74 | 0・0・0 / 0・0・0 | 554 |
| 23 マツイ電器店前 | 330 / 745 | 7781 / 33274 | 1・0 / 5・0 | 129 | 0・0・0 / 1・397・94,930 | 295 |
| 24 旧メンズトゥモローパートⅡ前 | 274 / 736 | 7867 / 33385 | 1・0 / 5・0 | 127 | 0・0・0 / 1・397・94,930 | 336 |
| 25 インフェイズ前 | 347 / 743 | 9278 / 34812 | 1・0 / 5・0 | 213 | 1・397・94,930 / 2・498・149,412 | 225 |
| 26 千石町通り商店街北側入口 | 260 / 607 | 8512 / 35932 | 0・0 / 3・0 | 378 | 0・0・0 / 2・498・149,412 | 287 |
| 27 まちなかミニ工房前 | 254 / 670 | 7692 / 32762 | 1・0 / 5・0 | 195 | 0・0・0 / 1・397・94,930 | 379 |

## #26／#27 Model E への引き渡し

拡張契約 `gold_location_urban_structure` の主キーは `location_id, radius_m, stat_reference_date`。既存の #32 特徴量と同じ入力行に、TS の `joinUrbanStructureAsOf` または Python の `join_urban_structure_as_of` で半径を指定して左結合する。TypeScript では `readUrbanStructureParquet` でローカルの Gold を読み込める。両方の半径を使う場合はそれぞれ結合してから半径名付きの列に展開する。評価時に正解が確定した時刻や予測対象時刻ではなく、発行時刻 `as_of_at_jst` を渡す。 [TS 実装](../src/static-features/urban-structure/features.ts) · [Parquet Adapter](../src/static-features/urban-structure/adapter.ts) · [Fabric 用 Python](../fabric/toyama_pulse_fabric/urban_structure.py) · [#26](https://github.com/nuance-sudo/buri-hackathon/issues/26) · [#27](https://github.com/nuance-sudo/buri-hackathon/issues/27)

- 統計基準日は Overture 版の日付 `2026-11-18`。各ソースの時点は `source_versions_json` で保持する。複合版の `published_at_jst` には、版付き抽出と参照点をまとめて利用可能と確認した時刻を採用した。この実行では `2026-12-07T21:12:39.428000+09:00`。有効開始日を満たし、統計基準日と公開時刻を過ぎており、失効日前の版を使う。公開時刻より前の予測行は都市構造が `null` となる。
- 比較は Model E の同じ基礎特徴量・モデル設定について、都市構造を追加する場合と追加しない場合で行う。発行時刻、地点、予測対象の時刻、欠測の正解を除いた評価集合、rolling-origin の分割、最終評価期間、乱数 seed、探索予算を固定する。都市構造が欠測の発行行も共通評価集合に残し、両条件の評価行数と利用可能な地点・時刻数を報告する。
- 全期間と利用可能期間で MAE、WAPE、地点別 MAE、バイアスを比較し、WAPE の分母が 0 の場合は未定義として記録する。三種一括の追加を比べ、必要なら同じ集合でソースごとの寄与も比較する。評価開始前に採用基準を決め、比較結果と版・評価期間を MLflow に残す。今回の実測確認はデータ結合までで、#27 の予測精度改善は未測定。

## 再現手順と成果物

`fetch` だけが外部通信を使う。既存の `DuckDBParquetAdapter` と `make verify` は拡張・実データを必要としない。初回の取得では DuckDB が使用する版・プラットフォームの署名済み `httpfs` と `spatial` を公式ホストから取得する。配置済みの拡張を使う場合は `URBAN_DUCKDB_EXTENSION_DIRECTORY` に拡張ディレクトリのルートを指定できる。駐車場の転記はコミット済みの参照マスタを使う。PDF と手動照合の証拠はローカルの Bronze に保存する。

```sh
npm run build
npm run urban-structure:fetch
npm run urban-structure:contracts
npm run urban-structure:build
npm run urban-structure:build
.venv/bin/python -m fabric.toyama_pulse_fabric.urban_structure \
  --input .artifacts/issue-33/input \
  --contracts .artifacts/issue-33/contracts \
  --output .artifacts/issue-33/python --spark
npm run urban-structure:verify
```

`--spark` はローカル PySpark と Java を使用する。SageMaker Studio の検証は #32 で用意した Java と PySpark を再利用した。Python CLI を同じ入力・同じ出力先で 2 回実行し、主キー重複 0 と Parquet 再読込一致を検証する。Fabric Notebook では `load_contract`、`build_features`、`to_dataframe` を呼び、JST と TIMESTAMP_MICROS の設定で DataFrame を得る。実 Fabric と OneLake の接続は #14 の検証範囲。 [Fabric 実装](../fabric/toyama_pulse_fabric/urban_structure.py)

| `.artifacts/issue-33/` 配下 | 内容 |
| --- | --- |
| `bronze/overture/` | Places／Transportation の別 GeoParquet、STAC 索引、取得対象・抽出件数・SHA-256・取得時刻の receipt |
| `bronze/road-census/` | 公式 CSV 2 件、SHA-256 台帳、列定義の説明資料 |
| `bronze/parking/`, `bronze/reference-maps/` | 決算原本・頁確認メモ、参照点の照合に使った地図 |
| `input/` | 27 地点×2 半径を生成する共通の正規化入力、版・ソース別カバレッジ |
| `contracts/` | TypeScript からエクスポートした JSON Schema、Spark StructType、型マッピング |
| `gold/` | TypeScript の JSON、DuckDB Parquet、半径別カバレッジ |
| `python/` | 独立 Python 出力、PySpark Parquet |
| `quality-report.json`, `logs/` | 54 行の比較、主キー確認、実行ログ、終了コード |

Stage 1 は [匿名合成 fixture](../data/fixtures/synthetic/urban-structure/README.md) のみで #33 の契約、円への空間結合、重複・欠測、as-of、TypeScript／Python／Parquet パリティを確認する。実データでは TypeScript と PySpark の Parquet をそれぞれ再読込し、TypeScript／Python の JSON とともに 54 行をキー単位で照合した。再実行で主キー重複 0。DuckDB Parquet の最大絶対差は 0、独立 Python と PySpark Parquet はいずれも約 `7.28e-12`。
