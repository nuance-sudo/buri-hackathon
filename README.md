# TOYAMA PULSE

**人の動きから、街を読み解く。**

富山市中心部（富山駅〜総曲輪・西町）の人流と路面電車を地図で可視化し、翌日の人流を予測する Web アプリです。2027 年 1 月 9 日の [BuriKaigi 2027 ハッカソン](https://toyama-eng.connpass.com/event/414926/) に向けて開発しています。

![富山駅周辺の人流と路面電車を重ねた3D表示](docs/images/pulse-city.png)

*歩行者・車両は人流と予定ダイヤに基づくシミュレーションです。建物の高さには推定を含みます。[表示の詳細](docs/pulse-buildings.md)*

## できること

地図はローカルとチーム限定プレビューで利用でき、日次予測は AWS で運用しています。[「まちの動き」の会話地図](docs/conversation.md)で、最新の実測から始めて、地点や時刻を引き継ぎながら過去の実測日や発行済みの予測に切り替えられます。ローカルの通常起動は固定応答です。[チーム限定プレビュー](docs/conversation.md#チーム限定プレビュー)では期間と回数を限定して実際のモデルを試せます。

以下の画面は収録済みデータの表示例です。予測には過去検証の結果を使用しています。

### PULSE — 人流の可視化

AI カメラ 27 地点の通行量を波紋で表示。時間スライダーやタイムラプスで街の変化を追えます。属性を収録した版では、地図で年代を選び、2地点の時間別の通過数を並べられます。地点詳細の「通行者」で[催事の日と普段の年代・性別ごとの通過数と構成比](docs/pulse-attributes.md)を比較できます。

![富山駅周辺の通行量を示す波紋と、時計を統合したタイムラプス](docs/images/pulse-playback.png)

### TRAM — 路面電車の予定とアクセス

市内電車 39 電停の路線・発車予定と、人流観測地点から電停までの直線距離を確認できます。

地図上の路線の光は予定本数を表します。電停を選ぶと、その時間帯の発車予定が開きます。

### FORECAST — 翌日の人流予測

Chronos-3 Small で翌日の通行量を 1 時間ごとに予測し、予測・実測・差分を地図とグラフで確認できます。

![総曲輪エリアの予測・実測グラフと、地点ごとの予測差を示す地図](docs/images/forecast-backtest.png)

## ローカルで試す

必要環境：Node.js 24、Python 3.12（venv・pip）、npm、GNU Make。Linux / macOS を想定しています。

```sh
git clone https://github.com/nuance-sudo/buri-hackathon.git
cd buri-hackathon
make setup
npm run preview:toyama
```

起動後に [2026 年 5 月 1 日 8 時の地図](http://127.0.0.1:4174/?date=2026-05-01&hour=8) を開くと、収録済みの人流と路面電車を確認できます。

予測の表示には別途データの指定が必要です。[起動・予測表示の手順](docs/loop-harness.md#人流と路面電車の地図で予測を見る)を参照してください。開発時の検証は `make verify` で実行できます。

## 仕組み

人流・市電ダイヤ・気象・イベントの公開データを収集・整形し、集計と翌日の人流予測に使います。結果を API 経由で地図とグラフに表示します。

![TOYAMA PULSE の AWS 構成図。画面・分析 API・人流予測・データ更新と、点線枠の分析検証構成](docs/images/aws-preview-architecture.png)

*点線枠の分析構成では、既存の日次台帳を使って[実データの集計と更新](docs/aws-analytics-real-data.md#東京での実行記録)を検証しました。[日次分析](docs/aws-analytics-real-data.md#日次分析の運用)は毎朝 09:10 に直近 11 日間の 27 地点を更新します。*

[配信と運用](docs/aws-preview.md) · [予測の仕組み](docs/forecast-flow.md) · [予測の評価結果](docs/forecast-rain.md#small)

## データと出典

- **人流**：[富山市 AI カメラ人流データ](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html)。定点カメラで数えた延べ通過数です。
- **市電**：[富山地方鉄道 市内電車 GTFS](data/reference/README.md#富山市内電車の路線形状)（CC0 1.0）。予定ダイヤを使用しています。
- **気象**：[気象庁の観測値](https://www.data.jma.go.jp/risk/obsdl/)と [Open-Meteo の予報](https://open-meteo.com/en/docs/single-runs-api)（JMA・ECMWF、[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）を加工して使用しています。
- **イベント**：[市・主催者の公表日程](docs/events-weather-data.md)を出典付きで記録しています。
- **地図・街並み**：[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) の建物・道路、富山市の資料、[国土地理院の地図・空中写真](https://maps.gsi.go.jp/development/ichiran.html)を加工して使用しています。

## 開発資料

- [企画・ペルソナ・困りごと](docs/personas-and-use-cases.md)
- [開発手順](AGENTS.md) · [ローカル検証](docs/loop-harness.md)
- [設計方針](docs/adr/0008-aws-hackathon.md) · [データ契約](docs/data-contract.md)
- [進捗・引き継ぎ](HANDOFF.md) · [GitHub Issues](https://github.com/nuance-sudo/buri-hackathon/issues)
