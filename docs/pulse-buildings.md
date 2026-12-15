# PULSE 観測27地点の建物

[制作ビューア](map-lab-cloud.md)の初期表示。単体版または `?dataset=pulse&basemap=offline` で外部タイルなしで開ける。赤丸を選択すると地点番号と名称を表示する。地点は[富山市 AI カメラ人流データを基にした推定位置](../data/reference/README.md)。人流実績や予測値は含まない。

本体のカメラ計算に合わせ、観測27地点から各辺まで最低250mの余裕をとった矩形（東経137.206〜137.222、北緯36.686〜36.709）。端末の表示領域は可変。市電全線や全地点の500m圏は保証しない。建物内の代表点で採否を決め、外接矩形中心の緯度で表示用に4分割した。行政界とは異なる。

| 北から順 | 輪郭 | 公表資料 | OSM高さ | 階数換算可 | 仮表示のみ |
| --- | ---: | ---: | ---: | ---: | ---: |
| 環水公園・駅北 | 934 | 0 | 284 | 9 | 641 |
| 富山駅周辺 | 1208 | 0 | 3 | 104 | 1101 |
| 県庁・城址公園 | 1172 | 0 | 1 | 52 | 1119 |
| 総曲輪・中央通り | 3049 | 7 | 0 | 143 | 2899 |

[総曲輪](sogawa-town.md)と[周辺版](sogawa-district.md)の重複を除く395件の照合を優先。OSM height は実測保証のない参考値で、表示中の高さを人流の分析には使用しない。階数換算は任意、残りの6mは表示専用。登録漏れや現況との相違、輪郭の重なりがあり得る。

## 再現手順と出典

[加工済みスナップショット](../data/map-lab/pulse.json.gz) は © OpenStreetMap contributors、[ODbL 1.0](https://www.openstreetmap.org/copyright)。2026-12-15に取得した建物と道路から抽出。建物の中庭は multipolygon の内部リングを使用。地点や既存資料は [出典記録](../data/map-lab/sogawa/NOTICE.md) と生成した manifest.json も参照。

```sh
bash tools/map-lab/verify.sh
node tools/map-lab/portable.mjs
```

npm run dev と build の前に [生成スクリプト](../tools/map-lab/build-pulse.mjs) が公開用3ファイルを再作成する。単体版は walkthrough/toyama-3d.html。

原資料の更新時は https://api.openstreetmap.org/api/0.6/map.json の bbox を西137.205、東137.223、緯度境界 36.685 / 36.6935 / 36.699 / 36.704 / 36.710 で4分割する。南から順に保存した応答を Python 3 と Shapely 2 で `python tools/map-lab/extract-pulse.py p0.json p1.json p2.json p3.json` に渡す。投稿者情報を含む原本はコミットしない。件数と既存形状・版の変更は再照合する。

## PULSE 本体の表示切り替え

「表示モード」内の「背景」で「地理院地図」と「3D街並み」を選ぶ。グリッド利用時は「グリッド」と表示する。地図左上のメニューからも背景を指定できる。通常は既存の背景で開き、URL に `?basemap=city-3d` を指定すると街並みで開始する。

街並みは斜め表示で開き、「真上」にも切り替えられる。地図に戻すと以前の背景と視点ボタンの選択に戻る。人流の時刻・選択地点・市電表示は共通。建物と道路の範囲外には街並みがない。市電の走行や歩行者の移動は未実装。

[表示データ生成](../apps/web/city-model.mjs) は既存の確認記録、その他の建物の OSM 高さ、階数×3.5m、仮の6mの順で高さを選ぶ。人流を読みやすくするため表示高を70%に縮め、32mを上限にする。調査用データや分析値には反映しない。建物と道路をまとめた JSON は Vite が別ファイルとして出力し、街並み選択時に地図が取得する。制作ビューアの起動は不要。

検証はルートで以下を実行する。

```sh
npm --prefix apps/web run typecheck
npm --prefix apps/web run build
npx --no-install vitest run tests/pulse-city.test.ts tests/pulse.test.ts tests/tram.test.ts
```
