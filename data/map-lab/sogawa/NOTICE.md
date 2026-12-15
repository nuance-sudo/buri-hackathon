# 総曲輪の建物パイロット — 出典と再利用

このディレクトリと `apps/map-lab/public/data/sogawa/` の建物データは、OpenStreetMap の建物輪郭を抽出・加工し、建物の高さ・階数・所在地に関する公表事実と確認記録を加えたデータベースです。

**© OpenStreetMap contributors.** OSM 由来のデータと、その派生データベースを **Open Database License 1.0（ODbL-1.0）** の条件で提供します。

- [OpenStreetMap の著作権とライセンス](https://www.openstreetmap.org/copyright)
- [ODbL 1.0 本文](https://opendatacommons.org/licenses/odbl/1-0/)
- [採用資料の出典台帳](catalog.json)
- [採用値・不採用値・棟対応の記録](height-ledger.json)

OSM 原本から建物10棟を選び、元の座標、タグ、要素ID、版、更新時刻を残しています。GeoJSON化では座標の経度・緯度順と外周リングの向きだけを整え、輪郭の手描き補正は行っていません。OSM の投稿者名・ユーザーID・changeset ID はこの抜粋には収録していません。

輪郭データの基準日時は **2026-06-01T08:52:28Z**、取得日時は **2026-12-14T23:49:09.591055Z（日本時間2026-12-15）** です。取得日の現況図であるとは限りません。元リクエスト、元応答のSHA-256、抽出範囲は `catalog.json` に記録しています。

自治体・設計者・施工者・運営者のページからは、少数の高さ・階数などの事実と出典URLを独立して記録しています。原資料の本文、図面、写真、PDFは同梱していません。それらの原資料をODbLで再配布できるという意味ではありません。資料公開日、ページ更新日、建物の竣工・開業日、今回の確認日を区別しています。

ビューアの背景にリアルタイム読込みする淡色地図は、建物データとは別の国土地理院コンテンツです。画面に出典とリンクを表示し、タイルをこのデータベースに保存・同梱していません。

- [地理院タイル一覧・利用方法](https://maps.gsi.go.jp/development/ichiran.html)
- [国土地理院コンテンツ利用規約](https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html)

このNOTICEは建物データの利用条件です。アプリケーションのソースコード全体のライセンスを変更するものではありません。

## 一〜四丁目版

[town.json](town.json) と [公開データ](../../../apps/map-lab/public/data/town/) の建物・道路は © OpenStreetMap contributors（ODbL 1.0）。町丁目境界は[『国勢調査町丁・字等別境界データセット』（CODH作成）](https://doi.org/10.20676/00000450)「令和2年国勢調査町丁・字等別境界データ」（e-Stat）を加工。富山市から総曲輪一〜四丁目を抽出し、GeoJSONへの変換、建物の町丁目判定と道路の切り出しに使用。[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。
