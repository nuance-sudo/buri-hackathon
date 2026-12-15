# 総曲輪と周辺の調査候補

2026-12-15 · [Issue #81](https://github.com/nuance-sudo/buri-hackathon/issues/81)

初期表示は総曲輪から城址公園周辺までの64件。データ選択で[資料照合版の10棟](sogawa-building-pilot.md)だけにも戻せる。建物名・IDで一覧を検索し、選ぶと地図が移動する。絞り込みは一覧のみ。地図には位置関係を確認できるよう周辺も残す。

## 形状と根拠

[取得条件](../data/map-lab/sogawa/acquisition.overpassql)は北緯36.686〜36.695、東経137.208〜137.217にかかる名前付き建物。2026-06-01基準のOSM応答67要素のうち、内周を含む県庁と日枝神社のrelation 2件と県庁の外周wayを除外。外周を範囲で切り取らず、既存10件に[追加54件](../data/map-lab/sogawa/district-ways.json)を合わせた。追加分は元ID、版、更新時刻、タグ、座標を保持。OSMの名称や棟対応は現地未照合。全建物の被覆率を示すものではない。

© OpenStreetMap contributors · ODbL 1.0。[出典・利用条件](../data/map-lab/sogawa/NOTICE.md)は追加分と[配信用データ](../apps/map-lab/public/data/district/)にも適用。原応答ハッシュと抽出範囲は配信用manifestに記載。

## 高さと現地作業

公表値5件、OSM収録値1件（防災危機管理センター、52.42m、基準未確認）、高さ未確認58件。既定は換算オフ。3・3.5・4m/階の切替は仮定を変えて見比べるためのもので、検証済みの係数ではない。階数が使える27件のみ表示を変更。未確認58件の原本はすべてnullのまま。残る31件は6mの仮表示で、一覧の「換算も不可」から選べる。

まずユウタウンと一番町スクエアビルの棟境界、ANAクラウンプラザホテル富山の高層部とOSMの4階表記の対応を確認する。この3件は全体への換算を保留。[調査票](../apps/map-lab/public/data/district/survey-template.csv)の建物IDごとに、撮影日、写真参照名、方位、観察した階数を記録する。高さの実測値と方法は計測した場合のみ記入する。入力済み票は再生成先とは別に保存。自動取込は未実装。

## 再生成

Node.js 24でリポジトリ直下から実行する。入力変更時は先に `node tools/map-lab/build-sogawa.ts --write`。初回は `bash tools/map-lab/setup.sh`、以降は `bash tools/map-lab/verify.sh`、単体版はその後で `node tools/map-lab/portable.mjs`。生成先は `walkthrough/toyama-3d.html`。ファイルからの起動はグリッド背景で、地理院タイルへの切替には通信が必要。WebGL対応環境で使用する。
