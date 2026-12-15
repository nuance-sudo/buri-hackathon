# 総曲輪一〜四丁目の3D地図

[制作ビューア](map-lab-cloud.md)の選択データ（初期表示は[PULSE 27地点](pulse-buildings.md)）。オフライン表示は `?dataset=town&basemap=offline` を指定する。丁目ボタンで地図と一覧を絞り込める。調査用CSVは全丁目を収録する。

| 対象 | 輪郭 | 公表高さ（概数含む） | 階数のみ | 両方未確認 |
| --- | ---: | ---: | ---: | ---: |
| 一丁目 | 99 | 0 | 2 | 97 |
| 二丁目 | 80 | 1 | 12 | 67 |
| 三丁目 | 67 | 4 | 0 | 63 |
| 四丁目 | 106 | 0 | 11 | 95 |
| 計 | 352 | 5 | 25 | 322 |

高さ未確認の建物は表示上6mとする。階数換算を有効にすると地上階数のある25件だけ階高を掛けて表示する。仮の高さは確定値に書き込まない。公表資料の高さ基準や対象棟については[照合記録](../data/map-lab/sogawa/height-ledger.json)を参照。

## 範囲と制約

2020年国勢調査の町丁目を結合した範囲に代表点が入るOSMの建物の閉じたwayを採用。境界をまたぐ輪郭は切らず、経緯度上で重なり面積が最大の丁目に割り当てる。住所の確定には使えない。未登録建物、relationのみの建物、建替えは現地調査で要確認。道路は周辺を含む103本のwayを切り出した参考線。[周辺64件](sogawa-district.md)のうち21件が重なるため合算しない。

## 再生成

リポジトリ直下で保存済みの[抽出結果](../data/map-lab/sogawa/town.json)から生成する。

```sh
node tools/map-lab/build-sogawa.ts --write
bash tools/map-lab/verify.sh
node tools/map-lab/portable.mjs
```

単体版は walkthrough/toyama-3d.html。原資料を更新するときだけ[OSM map API](https://api.openstreetmap.org/api/0.6/map.json?bbox=137.206,36.687,137.217,36.694) と [CODH富山市境界](https://geoshape.ex.nii.ac.jp/ka/topojson/2020/16/r2ka16201.topojson)を保存し、Python 3 と Shapely 2 で次を先に実行する。原資料には投稿者情報が含まれるのでコミット対象外とする。

```sh
python tools/map-lab/extract-town.py /tmp/sgmap.json /tmp/sgtopo data/map-lab/sogawa/town.json
```

更新時は件数、版、座標、重複、出典と[再利用条件](../data/map-lab/sogawa/NOTICE.md)を確認してテストの期待値を見直す。
