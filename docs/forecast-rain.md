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

## Small

[#69](https://github.com/nuance-sudo/buri-hackathon/issues/69) の過去検証。**Small 単体から降水・地点別補正までで WAPE は 3.50 ポイント改善**した。補正後の Mini との差は 0.10 ポイント。次の並行検証には Small の combined を推奨する。WAPE 20% 未満には届かなかった。

| 方式 | 11/1〜12/5 WAPE | MAE（人） | bias（人） | 12/6〜12 WAPE | MAE（人） |
| --- | ---: | ---: | ---: | ---: | ---: |
| 過去4週平均 | 29.48% | 69.52 | +21.31 | 25.61% | 55.27 |
| Mini | 26.42% | 62.30 | +1.67 | 25.21% | 54.41 |
| Small | 25.97% | 61.23 | +4.30 | 24.67% | 53.24 |
| Base（保存済み） | 25.75% | 60.72 | +6.54 | — | — |
| Mini ＋ 従来 LightGBM | 25.02% | 58.99 | +3.39 | 24.25% | 52.33 |
| Small ＋ 従来 LightGBM | 24.80% | 58.48 | +4.71 | 24.09% | 52.00 |
| Mini combined | 22.56% | 53.20 | +6.02 | 23.72% | 51.20 |
| **Small combined** | **22.46%** | **52.97** | **+6.66** | **23.69%** | **51.13** |

2026年の5〜23時台。27地点の全枠のうち、実測・7日前実測と全候補が揃った14,820/17,955枠（82.5%）と3,458/3,591枠（96.3%）を比較した。単体比較の16,302枠とは異なる。補正後の Small が Mini より良かったのは順に26地点中19地点と9地点。追加週の改善は一部の地点に偏った。

- 11/1の発行時に使える10/1〜30の14,649枠で、従来 LightGBM の比率と、地点補正後に混ぜる気象 LightGBM の比率を各0〜100%の25ポイント刻みで個別に探索。後者の探索では前者を50%に固定した。MAE 最小はどちらも50%。既に分析した期間のため、未知の期間での確認は残る。
- 雪予報と前日積雪は12/6〜12のみ保存版があり、補正対象は0枠。雪の日の効果は未判定。[試合補正](forecast-events.md)も前日までの取得を確認できた予定は0件。公表日だけで再現すると、試合前後の各84枠で WAPE が26.77%から28.51%、23.89%から28.78%に悪化した。
- 予報は事後取得した過去の版。日次発行台帳、当日午後の更新、地下道配分は対象外。運用版の切替は行っていない。

### 再現手順

実行IDは `issue-69-20261214`。上記の Mini 実験一式を `$base` に置き、木の予測ファイル名を `predictions.csv` に揃える。`$PY` は [Chronos 環境](forecast-backtest.md) に pandas を追加した Python、`CHRONOS_MODEL_DIR` は固定版 Small の重みを置いたディレクトリ。追加の保存資料は雪モデル、気象の再現入力と同階層の `provenance.json`、予定台帳、任意の Base 比較 CSV。実データは Git 管理外。

```sh
HF_HUB_OFFLINE=1 "$PY" -m tools.forecast.ensemble_predict "$base/input.csv" "$base/small.csv"
python -m tools.forecast.ensemble_study --study "$base" --small "$base/small.csv" \
  --snow "$base/snow.json" --archive "$base/inputs.json" --calendar "$base/calendar.json" \
  --base "$base/paired.csv" --output .artifacts/issue-69-20261214
python -m unittest tools.forecast.test_ensemble_study tools.forecast.test_ensemble_adjust
```

`run.json` にモデル版・探索結果・ハッシュ、`scores.csv` に日付・地点・時台・降水予報（0.5 mm 以上、未満、欠測）・雪・試合別の成績を出力する。
