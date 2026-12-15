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

「表示モード」内の「背景」で「地理院地図」と「3D街並み」を選ぶ。グリッド利用時は「グリッド」と表示する。地図左上のメニューからも背景を指定できる。実データは3D街並み、合成データはグリッドで開く。URL の `?basemap=gsi-photo` で航空写真から開始できる。URL、環境変数 `VITE_DEFAULT_BASEMAP`、データ区分の順に有効な設定を優先する。

街並みは斜め表示で開き、「真上」にも切り替えられる。地図に戻すと以前の背景と視点ボタンの選択に戻る。人流の時刻・選択地点・市電表示は共通。建物と道路の範囲外には街並みがない。市電・歩行者の表示は下記のシミュレーションを使用する。

[表示データ生成](../apps/web/city-model.mjs) は既存の確認記録、その他の建物の OSM 高さ、階数×3.5m、仮の6mの順で高さを選ぶ。人流を読みやすくするため表示高を70%に縮め、32mを上限にする。調査用データや分析値には反映しない。建物と道路をまとめた JSON は Vite が別ファイルとして出力し、街並み選択時に地図が取得する。制作ビューアの起動は不要。

検証はルートで以下を実行する。

```sh
npm --prefix apps/web run typecheck
npm --prefix apps/web run build
npx --no-install vitest run tests/pulse-city.test.ts tests/pulse.test.ts tests/tram.test.ts
```

## 市電と歩行者のシミュレーション

[ローカルプレビュー](loop-harness.md)の実データで `?basemap=city-3d&date=2026-05-01&hour=8` を開き、富山駅に拡大する。「動きを停止」で時刻を固定できる。端末の視差効果軽減設定または `motion=reduce` では停止状態で開始する。合成環境では表示しない。通常の時間スライダーで時間帯を変えると、その時間の00分に戻る。分単位の動きを見るときは時間スライダーの自動再生を止める。

- 市電は富山地方鉄道 [GTFS](../data/samples/chitetsu-tram-gtfs/README.md) 0abf15c1（CC0 1.0）の17経路、平日と土日祝を合わせて723便を対象とする。2026-03-14〜2027-03-13のうち、APIが同じ日付と版の有効なダイヤを返す場合だけ表示。平均表示では本体の参照日を使う。運行情報は予定で、車両色は識別用。電停間の形状を累積距離で等速補間し、時刻が同じ2区間は瞬時に次の位置へ進む。時間帯内を12倍速で5分間ループする。市電の表示設定で車両も非表示にできる。
- 歩行者は時間ごとの正の通過量50人につき1記号（切り上げ、地点ごと最大32）。予測時は予測量、平均時は平均量を使う。欠損とゼロは記号を置かず、元の地図の凡例で区別する。差分表示では歩行者を隠す。道路と建物は © OpenStreetMap contributors（ODbL 1.0）。観測地点の周囲85mで歩道などを優先して建物を除いた線を4本選び、演出用の速度で往復する。実際の経路・人数・方向や通行可否は表していない。
- [描画処理](../apps/web/src/pulse/drawMotion.ts) は地図の座標を画面に投影し、Canvasに市電と歩行者を重ねる。建物による遮蔽は行わない。縮小すると歩行者を点で表す。
- [生成データ](../data/map-lab/motion.json) は3D表示時に読み込む。再生成は Python 3 と Shapely 2 でリポジトリ直下から `python tools/map-lab/build-motion.py /path/to/feed.zip` を実行する。入力は上記版の原本（SHA-256 f144fe5749ba47078e3f0ee0c8fa53b9dcc1dc3c142676d6c8fd4bd57353669f）。検証コマンドは `npx --no-install vitest run tests/city-motion.test.ts`。

## 水辺・公園と時間帯別の光

3D街並みの左上メニューから「環水公園・富岩運河」「城址公園・松川」を選択するとその付近へ移動する。建物と道路の収録範囲は従来どおり。北端からはみ出る環水公園と富岩運河の水面だけ北緯36.7121度まで延長した。この部分の建物や園路は未整備。

選択中の日本時間で朝（5〜9時台）、昼（10〜15時台）、夕方（16〜18時台）、夜（19〜翌4時台）の4種類を切り替える。建物の光源と地面・公園・水面・道路の色が変わる。夕方・夜には市電の前照灯を描く。時刻は固定の演出で、季節ごとの日出・日没や建物の落とす影は計算しない。通過量の色分けや地理院地図には適用しない。

[地物の抽出結果](../data/map-lab/landscape.json) は © OpenStreetMap contributors、[ODbL 1.0](https://www.openstreetmap.org/copyright)。公園・庭園16面、水面37面、水面のない区間の中心線17本を収録。これらは切り出し後の形状数で、施設数や河川数とは異なる。公園区画には広場や舗装部分も含む。橋の下など中心線のみの部分の幅は表示用の仮定。

再生成には上記4分割の入力と [富岩運河](https://api.openstreetmap.org/api/0.6/relation/2596158/full.json)・[河川水面](https://api.openstreetmap.org/api/0.6/relation/9431253/full.json) の全構成要素を使う。Python 3 と Shapely 2 で以下を実行する。

```sh
python tools/map-lab/build-landscape.py p0.json p1.json p2.json p3.json rel2596158.json rel9431253.json
npx --no-install vitest run tests/pulse-city.test.ts
```
