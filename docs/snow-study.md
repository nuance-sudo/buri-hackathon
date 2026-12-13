# 富山の降雪・積雪と通過数の検証

[#34](https://github.com/nuance-sudo/buri-hackathon/issues/34) と [#27](https://github.com/nuance-sudo/buri-hackathon/issues/27) のローカル分析。観測された人流の比較と、翌日予測の検証は独立して実行する。Python 3.12以降の標準ライブラリで動作する。

## 雪のある時間を比べる

`observations.csv` の列は次の順で指定する。

```csv
date,location_id,hour,actual,holiday,event,precipitation_mm,snowfall_cm,snow_depth_cm
```

- 地点番号を文字列、日付をJSTの年-月-日、時刻を0〜23の整数とする。1地点・1時間に1行。欠測は空欄、有効な通過数ゼロは0。キー自体がない行は補わない。
- 祝日区分と行事の有無は各0または1。観測時間の比較では、行事ありと区分不明を両側から外す。季節差を抑えるため、前後6週で同じ地点・曜日・祝日区分・時刻に限定する。
- [富山市AIカメラの延べ通過数](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html) と[気象庁の時別値](https://www.data.jma.go.jp/risk/obsdl/) を加工。[気象の方針](adr/0005-weather-obsdl-unification.md) に従い、富山47607の積雪は正時、降水と降雪はその後1時間の合計を使う。品質不良や未観測をゼロに置き換えない。
- `snow` は降雪1 cm以上。`cover` は降雪と降水量が0で積雪1 cm以上。`rain` は降雪と積雪が0で降水量0.5 mm以上。微量降水・みぞれなどを完全に分離できない。`clear` は3値がすべて0で、比較先に用いる。気象要素に欠測があれば `unknown`、他は `other`。
- 出力は05〜23時台。対象ごとに基準人数（比較先の平均）と件数を出す。2回未満、基準ゼロ、欠測はそれぞれ理由を残す。`status=ok` の地点・条件ごとに実測合計÷基準合計×100で維持率を求める。時間数と日数を併記し、少ない標本の解釈には注意する。
- 今回は2025年11月〜2026年4月の入力から12月〜3月を集計した。祝日と12/28〜1/4を同じ特別日区分とし、主集計から除外した。既存行事表に加え、[駅周辺の主催者記録](https://toyamachimirai.com/past/) から12/11・20・21、2/8・14、3/7・8、4/9を全地点で行事日とした。未収録の行事・交通障害や計測誤差の影響は残る。同一人物の経路や屋根の因果効果は判定できない。

## 雪の予報を使う

`forecast-input.csv` は別途用意する。前後6週の比較表は将来の値を含むため、ここには渡さない。

```csv
date,location_id,hour,actual,chronos,forecast_mm,forecast_snow_cm,previous_depth_cm
```

- `actual` は実測通過数、`chronos` は[基準モデルの検証](forecast-backtest.md) と同じChronos-3 Miniの中央値。28日分の人流を2日前まで使い48時間を予測し、後半24時間を利用。予報は対象日の前日21時までに利用できる版を入力側で選ぶ。CLIは取得時刻を判定しない。
- 2025年11月〜2026年3月の過去検証には、[Open-Meteo Single Runs](https://open-meteo.com/en/docs/single-runs-api) の ECMWF IFS を使用した。富山駅付近（36.70, 137.21）、前日00 UTC 初期値で固定。[時間降水量・降雪量](https://open-meteo.com/en/docs/ecmwf-api) は対象枠の終了時刻で取得し、同じ予報版の前後1時間と対象時間を1対2対1で平均した。日付境界では隣の欠けた値を中心値で補う。前日15時の富山地方気象台の積雪を併用し、その日の21時に使えると仮定した。
- [無料APIの条件](https://open-meteo.com/en/terms) に従い、非商用の研究に限定。Open-Meteo・ECMWFのデータを加工（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）。計算版を後日取得しており、当時の公表・受信時刻と観測値の訂正履歴は未確認。[#28](https://github.com/nuance-sudo/buri-hackathon/issues/28) の事前発行実績とは分ける。
- 降水予報を0.1 mm未満、0.5 mm未満、それ以上に分け、各地点で（実測＋10）÷（Chronos＋10）の中央値を2日前までの05〜23時台から推定する。雪補正はさらに降雪予報0.1 cm以上を優先し、それ以外を前日の積雪1 cm以上と未満に分ける。降水補正は倍率1、雪補正は同じ降水帯の倍率を24件分の重みで混ぜ、倍率を0.4〜2に制限する。降水予報がなければ元の予測、雪の区分が不明なら降水補正に戻す。
- 2026年1〜3月、祝日・行事日を含む05〜23時台で実測と3予測すべてが有効な枠を比較する。事前条件は、全体と降雪中、積雪のみの各MAEが降水補正を下回り、雪も降水もない時間の悪化が2%以内の場合に次の冬の並行検証に進むこと。運用採用には別期間の実績が必要。

## 実行方法

```sh
base=.artifacts/snow
python -m tools.forecast.snow_comparison --input "$base/observations.csv" --output "$base/matched.csv"
python -m tools.forecast.snow_adjust --input "$base/forecast-input.csv" --output "$base/winter.csv"
.venv/bin/python -m pytest -q tools/loop/tests/test_snow_comparison.py tools/loop/tests/test_snow_adjust.py
```

実データと分析レポートはGitに含めない。出力は研究用CSVで、配信用テーブルの契約やAPIへの接続は別途検証する。
