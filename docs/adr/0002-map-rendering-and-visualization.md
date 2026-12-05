# ADR 0002 地図描画と可視化の方針

2026-12-05 採用。対象は地図の描画エンジン、背景地図の切替、人流・公共交通・イベント比較の表示です。 [ADR 0001](0001-project-foundation.md) · [地図データ調査 #5](https://github.com/nuance-sudo/buri-hackathon/issues/5) · [PULSE #10](https://github.com/nuance-sudo/buri-hackathon/issues/10) · [TRAM #11](https://github.com/nuance-sudo/buri-hackathon/issues/11) · [調査記録](../gtfs-map-buildings.md) · [地図プロトタイプ](../map-prototype.html)

## 背景

富山駅から総曲輪・西町までの約 2 km 四方を中心に、AI カメラ 27 地点の観測通行量と、市内電車 GTFS に収録された 39 電停の予定運行を扱います。調査時点で PLATEAU の富山市モデルは未公開で、中心部の OSM 建物 7,954 棟のうち高さまたは階数属性を持つのは 6.5%（519 棟）でした。 [人流データ調査](../ai-camera-pedestrian-data.md) · [GTFS・建物データ調査](../gtfs-map-buildings.md)

プロトタイプを実機で操作し、背景地図、俯瞰・斜め表示、人流の表現、時間帯を変えたときの共用軌道と電停の見え方を比較しました。中心市街地の広さとデータの精度を踏まえ、軽量な WebGL の 2D / 斜め 2.5D 表示で人流と路面電車を際立たせます。Stage 1 の E2E では時刻・カメラ・画面サイズを固定し、外部通信なしで再現できることを要件とします。 [地図プロトタイプ](../map-prototype.html) · [ハーネスの使い方](../loop-harness.md)

## 決定事項

描画エンジンは **MapLibre GL JS** を採用します。背景地図はアダプターで切り替え、人流・路面電車・イベント比較のレイヤーと時間スライダーを共通で使います。

| 構成 | 背景地図と使い方 |
| --- | --- |
| 初期表示（開発・展示） | 国土地理院のシームレス空中写真 `seamlessphoto`（CC BY 4.0 互換、API キー不要）。街区や目印を見分けやすくし、`raster-brightness-max`・`raster-saturation`・`raster-contrast` で暗めに調光して、人流と路面電車を見やすくする。 [地理院タイル一覧](https://maps.gsi.go.jp/development/ichiran.html) |
| オンライン切替候補 | 国土地理院の最適化ベクトルタイル `optimal_bvmap-v1.pmtiles` のダークテーマ、または地理院淡色地図 `pale`。PMTiles は約 16.9 GB の単一ファイルから HTTP Range Request で必要な範囲を読み込み、`BldA` を一律 10 m で簡易押し出しする。建物高さは参考表示とする。 [最適化ベクトルタイル](https://github.com/gsi-cyberjapan/optimal_bvmap) · [地理院タイル一覧](https://maps.gsi.go.jp/development/ichiran.html) |
| Stage 1 / CI | 外部タイル URL のないローカル空スタイルに経緯度グリッド GeoJSON と匿名合成 fixture を重ねる。描画ライブラリもローカルで配信し、外部通信をゼロにする。 [匿名合成 fixture](../../data/fixtures/synthetic/transit/README.md) |
| 将来拡張 | MapLibre のスタイル URL を切り替え、Amazon Location Service Maps V2 や S3 / CloudFront で配信する自前の PMTiles・建物 GeoJSON に差し替えられる構成とする。 [Amazon Location Service Maps](https://docs.aws.amazon.com/location/latest/developerguide/maps.html) |

国土地理院のデータを使う表示では出典を明示し、加工した場合はその旨を添えます。プロトタイプのグリッド表示は地図タイルを取得せず、描画ライブラリは起動時に CDN から読み込みます。Stage 1 用の構成は #10 で実装します。 [調査記録](../gtfs-map-buildings.md) · [PULSE #10](https://github.com/nuance-sudo/buri-hackathon/issues/10)

| 機能 | 表現と操作 |
| --- | --- |
| PULSE | 数値付きのパルス波紋を初期表示とし、ヒートマップ・差分ピン・3D 柱に切り替えられるようにする。地点ごとの延べ通過カウントを示し、計測値 `0` と未計測 `null` を凡例と表示で区別する。個人の移動経路やユニーク人数の推定は対象外とする。 |
| TRAM | 共用する物理軌道を重複のない区間セグメントにまとめ、1 区間を 1 本の線で描く。対象日に有効な実 GTFS の予定運行本数（本/時）に応じて色・太さ・発光を変えるダイヤ密度グローを既定とし、0 本の区間は消灯した点線にする。系統別カラーへの切替も残す。主要電停では本数とミニバーを常時表示し、クリック時のポップアップは詳細確認に使う。 |
| タイムライン HUD | 時間スライダーに 1 日推移の波形ミニグラフ（駅エリア人流・総曲輪エリア人流・電車予定本数）を組み込み、選択時刻の値をライブ計器 HUD に表示する。クリック操作を挟まず、日内変動と時間帯ごとの関係を同じ画面で確認できるようにする。 |
| RIPPLE | イベント時の観測通行量について、基準日比の差分ピンと増減率を示す。比較条件と欠損を明示し、基準値が 0 の増減率は未定義とする。観測された差分からイベントの因果効果は断定できない旨を添える。 [RIPPLE #13](https://github.com/nuance-sudo/buri-hackathon/issues/13) |

ADR 0001 のデータ契約に従い、座標参照系を明示し、時刻を `Asia/Tokyo` に統一します。出典・取得日・データ版と、実測・予定・推計・行政計画・仮想シナリオ・合成 fixture の区分を保持します。TRAM はダイヤの版と有効期間を明示し、対象日に有効な版がない場合はデータなし（`null`）として表示します。GTFS の予定値から実運行本数・実車両位置・実乗客数は推定しません。 [データ契約](0001-project-foundation.md#データ契約) · [GTFS の照合ルール](../gtfs-map-buildings.md#混同防止ルールsilver--gold--api-契約)

## 不採用・保留とした選択肢

| 選択肢 | 理由 |
| --- | --- |
| CesiumJS + Resium | 初期の描画エンジンとして不採用。PLATEAU の公開状況と OSM の高さ属性率を踏まえると、対象範囲の表示に 3D 地球儀や地形・3D Tiles の読み込みを組み込む利点が小さい。 |
| Google Maps Photorealistic 3D Tiles | 初期スコープでは保留。写真ベースの 3D 建物を活用する機能は初期要件の範囲外で、外部配信・認証に依存する構成は Stage 1 で使えない。 |
| Leaflet | 初期の描画エンジンとして不採用。斜め 2.5D 表示、ベクトルタイルのスタイル、建物や人流の押し出しを同じ描画基盤で扱う方針に対して追加実装が必要になる。 |
| 路面電車の光の粒アニメーション | 不採用。軌道上を移動する粒は密度を読み取りにくくし、予定ダイヤを実車両位置と誤認させるおそれがある。 |

## 影響と後続タスク

- #10 の地図実装基盤を MapLibre GL JS に更新し、PULSE と時間スライダーを実装する。ローカル空スタイルと固定カメラ・時刻・画面サイズでの E2E に加え、外部リクエストが発生すると失敗することを受入条件に含める。 [PULSE #10](https://github.com/nuance-sudo/buri-hackathon/issues/10)
- #11 の TRAM に物理軌道の重複排除、対象日の GTFS に基づくダイヤ密度グロー、主要電停の本数・ミニバーを反映する。電停と観測地点の距離・位置関係は #7 の参照座標を使って検証する。 [TRAM #11](https://github.com/nuance-sudo/buri-hackathon/issues/11)
- #7 で AI カメラ 27 地点の WGS84（`EPSG:4326`）参照座標マスタを整備し、根拠と精度区分を保持する。 [データ契約 #7](https://github.com/nuance-sudo/buri-hackathon/issues/7) · [調査記録](../gtfs-map-buildings.md)
