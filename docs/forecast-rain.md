# 翌日の通過人数を降水予報で補正する実験

[#27](https://github.com/nuance-sudo/buri-hackathon/issues/27) のローカル過去検証。前日21時に翌日24時間を予測する想定で、[初回検証](forecast-backtest.md) と同じく、人流の観測値は対象日の2日前までとする。Chronos-3 Mini は追加学習せず、前回の数値予測を固定する。公表・取得を後から再現した計算は [#28](https://github.com/nuance-sudo/buri-hackathon/issues/28) の事前発行実績に数えない。

## 予報版と入力

- [Open-Meteo Single Runs API](https://open-meteo.com/en/docs/single-runs-api) の気象庁メソモデル（JMA MSM）を使用。富山駅周辺の代表点（北緯36.70度・東経137.21度）で、前日06 UTC（15時 JST）初期値の版を優先する。版がないか翌日全時間が欠測なら03、00 UTC の順に探す。同じ日に複数の版を混ぜない。初期時刻は公開時刻と異なる。
- [時間降水量](https://open-meteo.com/en/docs/jma-api) は直前1時間の合計で雪なども含む。JST の23時台には翌日0時の値を使う。1 mm以上は1、未満はそのままの値を使う。降水確率ではない。欠測はゼロと別に扱う。
- 取得元は Open-Meteo、気象庁。加工対象のデータは [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。[無料APIの条件](https://open-meteo.com/en/terms) に従い、今回は非商用の個人研究に限定する。サービス利用・展示用の取得経路や料金は [#30](https://github.com/nuance-sudo/buri-hackathon/issues/30) で別に確認する。外部通信は検証コマンドに含めない。
- 保存先は `runs/06/2026-10-01.json` のように、初期値のUTC時と日付で分ける。`tools/forecast/rain_runs.py` の `source_url` が返すURLの応答をバイト列のまま保存する。同名の `.meta` に `url`、タイムゾーン付きの実取得時刻 `fetched`、原本の `sha256` をJSONで記録する。既存の原本は上書きしない。
- 通常モードは前日21時までの取得記録がある版だけを選ぶ。`--replay` を指定した場合に限り、後日に取得したアーカイブを使う。選択根拠は `rain.runs.json` に残す。予測計算の `rain_model` は変換済みCSVを受け取るため、版の選択は必ず先に実行する。
- `input.csv` は `date,location_id,hour,actual,holiday,year_lag`。JST の日付、2桁の地点番号、0〜23時、品質が有効な延べ通過数、祝日フラグ（0/1）、364日前の同時刻の有効な通過数。日付×地点×24時間を一意にそろえ、欠測値は空欄、有効なゼロは0にする。前回の研究では2026-01-01〜12-12を使用し、前年分は2025-09-09〜12-13の取得分を使った。[富山市 AI カメラ人流データ](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html) を加工。
- `chrono.csv` の必須列は同じ3キーと `chronos`。28日履歴、2日前までの入力から翌日を予測した中央値。予測不能はそのキーの値を空欄にする。対象期間の行自体が欠けていればエラーとする。

## 比較条件

LightGBMは2026年2月1日以降のデータを用い、10月1日から7日ごとに再学習する。学習に使える最新の正解は、各更新日の2日前。更新の間も各予測日の2日前までの値で特徴量を作る。目的関数は絶対誤差、160回、seed 27、CPU 1スレッド。各モデルのパラメータ、版、学習範囲、入力・出力のハッシュを台帳に保存する。

| 出力 | 計算 |
| --- | --- |
| reference | 人流・カレンダー・52週前の値を使った従来LightGBMとChronosの平均 |
| improved_mix | 直近42日間の平日・休日別、同時刻の中央値からのずれを地点規模に合わせて学習するLightGBMとChronosの平均 |
| weather_only | 上記の新しいLightGBMに降水スコアと、過去の予報が毎時0.5 mm以上・未満だった時間の人流傾向を追加。予報の欠測時には気象なしの新しいLightGBMを利用 |
| weather_mix / weather_75 | weather_only を50%または75%、残りをChronosで予測 |
| calibrated | reference に地点ごとの降水予報に応じた倍率を掛ける。予報欠測時と0〜4時は倍率1 |
| combined | calibrated と weather_only の平均 |

地点補正では、前後1時間とその時間の予報を1対2対1で平均する。同日内の隣接予報がなければ中央の値を使う。0.05、0.3、0.7を境界とする4区分ごとに、その地点の実測と直前8週の同曜日同時刻の中央値の比を学ぶ。4週未満は除外し、分子・分母に10人を足す。2日前までの05〜23時台の比の中央値を標本数に応じて1に近づけ、0.4〜2倍の範囲に収める。屋根の有無や観測された当日の降水は入力していない。

10月の共通枠のMAEが最小の候補を固定し、11月1日〜12月5日と12月6〜12日に分けて評価する。両期間で従来平均を上回り、最後の週にMAEが2%以上改善し、評価可能な地点の過半数で改善した場合に前日発行での並行検証を推奨する。過去に同期間で傾向を調べているため、未知の期間での性能は別途確認する。

## ローカル実行

実験用の Python 3.13 環境（pandas 2.3.3、NumPy 2.2.6、LightGBM 4.7.0）を使う。下記では上の入力を `.artifacts/rain` に用意している。実データはリポジトリに含めない。

```sh
export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1
python -m unittest tools.forecast.test_rain_model tools.forecast.test_rain_blend
.venv/bin/python -m pytest -q tools/loop/tests/test_rain_runs.py
base=.artifacts/rain
python -m tools.forecast.rain_runs "$base/runs" "$base/rain.csv" \
  --first 2026-04-03 --last 2026-12-12 --replay
python -m tools.forecast.rain_model --input "$base/input.csv" \
  --rain "$base/rain.csv" --output "$base/trees.csv"
python -m tools.forecast.rain_blend --input "$base/input.csv" --rain "$base/rain.csv" \
  --trees "$base/trees.csv" --chronos "$base/chrono.csv" --output "$base/blend.csv"
```

計算結果は `blend.csv`、選定候補・集計・入力ハッシュ・予報の取得モードは `blend.metrics.json` に出力する。実測、前週値、Chronos、全候補がそろう地点時間を共通の母集団とする。0〜4時台は別集計。MAE は絶対誤差の平均、WAPE は絶対誤差合計を実測合計で割った百分率（分母0は未定義）、bias は予測から実測を引いた差の平均。
