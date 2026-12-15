# 総曲輪と周辺の調査候補

2026-12-15 · [Issue #81](https://github.com/nuance-sudo/buri-hackathon/issues/81)

初期表示は[PULSE 27地点](pulse-buildings.md)。[総曲輪一〜四丁目](sogawa-town.md)も選択可能。周辺版は総曲輪から城址公園周辺までの64件。データ選択で[資料照合版の10棟](sogawa-building-pilot.md)だけにも戻せる。建物名・IDで一覧を検索し、選ぶと地図が移動する。絞り込みは一覧のみ。地図には位置関係を確認できるよう周辺も残す。

## 形状と根拠

[取得条件](../data/map-lab/sogawa/acquisition.overpassql)は北緯36.686〜36.695、東経137.208〜137.217にかかる名前付き建物。2026-06-01基準のOSM応答67要素のうち、内周を含む県庁と日枝神社のrelation 2件と県庁の外周wayを除外。外周を範囲で切り取らず、既存10件に[追加54件](../data/map-lab/sogawa/district-ways.json)を合わせた。追加分は元ID、版、更新時刻、タグ、座標を保持。OSMの名称や棟対応は現地未照合。追加5件は[資料照合記録](../data/map-lab/sogawa/district-review.json)を参照。全建物の被覆率を示すものではない。

© OpenStreetMap contributors · ODbL 1.0。[出典・利用条件](../data/map-lab/sogawa/NOTICE.md)は追加分と[配信用データ](../apps/map-lab/public/data/district/)にも適用。原応答ハッシュと抽出範囲は配信用manifestに記載。

## 高さと現地作業

公表値7件、OSM収録値1件（防災危機管理センター、52.42m、基準未確認）、高さ未確認56件。既定は換算オフ。3・3.5・4m/階の切替は仮定を変えて見比べるためのもので、検証済みの係数ではない。階数が使える24件のみ表示を変更。未確認56件の原本はすべてnullのまま。残る32件は6mの仮表示で、一覧の「換算も不可」から選べる。

まずユウタウンと一番町スクエアビルの棟境界、ANAクラウンプラザホテル富山の高層部とOSMの4階表記の対応を確認する。富山県民会館の会議棟とホール棟も含め、この4件は全体への換算を保留。[調査票](../apps/map-lab/public/data/district/survey-template.csv)の建物IDごとに、撮影日、写真参照名、方位、観察した階数を記録する。高さの実測値と方法は計測した場合のみ記入する。入力済み票は再生成先とは別に保存。自動取込は未実装。

## 再生成

Node.js 24でリポジトリ直下から実行する。入力変更時は先に `node tools/map-lab/build-sogawa.ts --write`。初回は `bash tools/map-lab/setup.sh`、以降は `bash tools/map-lab/verify.sh`、単体版はその後で `node tools/map-lab/portable.mjs`。生成先は `walkthrough/toyama-3d.html`。ファイルからの起動はグリッド背景で、地理院タイルへの切替には通信が必要。WebGL対応環境で使用する。

## 2026-12-15 公開資料での追加検証

64件のIDと輪郭を照合し、5件を追加調査。前版で階数換算できた2件について、3.5m/階の試算と市の概数を比較した。市の高さの定義は未確認。現地計測や全64件の精度評価ではない。

| 対象 | 旧表示の試算 | 資料による判断 |
| --- | ---: | --- |
| 富山国際会議場 | 4階 × 3.5 = 14m | [市・大手町西地区](https://www.city.toyama.lg.jp/shisei/machizukuri/1015125/1015129/1011786/1011769.html)の約27m。延床面積は[会議場](https://www.ticc.co.jp/outline/)と整合。地上4階と6階の差は要確認。 |
| 市営総曲輪駐車場 | 5階 × 3.5 = 17.5m | [市・再開発資料](https://www.city.toyama.lg.jp/shisei/machizukuri/1015125/1015129/1011786/1011775.html)の約22m。[施設案内](https://www.city.toyama.lg.jp/shisei/shisetsu/1011072/1011073/1018337/1018501.html)も6階。元の5階はosm_num_floorsに保持。 |
| ANAホテル | 保留 | 市の東地区と[ホテル](https://www.anacrowneplaza-toyama.jp/company/)は19階。約81mは候補のみ。 |
| 県民会館 | 8階 × 3.5 = 28m | [県](https://www.pref.toyama.jp/1508/kendodukuri/toshikeikaku/kenchiku/kansei/18kenminkaikan.html)によると会議棟8階、ホール棟3階のため換算停止。 |
| 防災危機管理センター | OSM 52.42m | [県](https://www.pref.toyama.jp/1900/20221011-1.html)と階数のみ一致。 |

[市の令和5年度都市計画基礎調査](https://opdt.city.toyama.lg.jp/dataset/r5tosikeikakukisotyosa)は小地域集計のため建物への割り当てには使用していない。
