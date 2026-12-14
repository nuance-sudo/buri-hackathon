# 人流の過去検証（#27）

[Chronos-3 Mini の研究レポートを開く](chronos-report.html)　HTML ファイルをダウンロードしてブラウザで開くと、地点別に実測と予測を比較できます。

[収集済みの人流](forecast-data.md) を使った再現実験。出典は [富山市 AI カメラの公開統計](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html)。時間ごとの延べ通過数を扱う。前日中に実際に発行した [#28](https://github.com/nuance-sudo/buri-hackathon/issues/28) の予測と集計を分ける。

[3 モデルの追加比較](forecast-study.html#base)では、予測と実測がそろう 16,302 枠で MAE は Mini 64.04 人、Small 62.68 人、Base 62.03 人だった。日次運用では [Small を採用した](forecast-daily.md#翌日版の基準モデル)。初回の 4 方式がそろう 14,820 枠に限ると、Mini は 62.30 人、Base は 60.72 人だった。いずれも 05〜23 時台の未補正の過去検証。実際に前日中に発行した予測は[別に照合する](forecast-daily.md)。

気象の追加実験は[降水予報を使った地点別の補正](forecast-rain.md)を参照。前回のChronos予測を固定し、先に選んだ候補で後続期間の精度を比べる。

## 実験前に固定する条件

- 2026 年 10 月を検証期間、11/1〜12/5 を最終評価期間とする。予測対象日の前日 21 時 JST に発行する想定で、実測が観測翌日の正午から利用可能と仮定する。観測日を D とすると D の予測入力は D−2 まで。12/6 の一括取得版には当時の公開遅延や訂正前の値が残っていないため、実運用での精度は別途検証する。
- 各日 27 地点 × 24 時間を予測し、05〜23 時の品質が `ok` で全モデルの出力がある枠を主評価に使う。計測ゼロを含め、未取得と注記のない終日ゼロを除く。00〜04 時は別集計とする。
- 前週値と過去 4 週の同曜日・同時刻の有効値平均（A）を基準とする。B は A と 2 日前の同時刻の加重平均。全地点共通の重みを予測のたびに直近 56 日の主評価時間帯で最小二乗推定し、0〜1 に制限する。各訓練日も同じ公開遅延を仮定する。
- [Chronos-3 Mini](https://huggingface.co/amazon/chronos-3-mini) は追加学習なし。直近 28 日分の時間軸を維持して欠測を NaN とし、地点ごとに 48 時間先までの中央値を推論する。末尾 24 時間だけを使い、負値をゼロに丸め、全欠測の場合は出力しない。モデル・期間・窓幅を固定し、探索は行わない。
- 運用候補は A を初期値とする。切り替えは、両期間で A より主評価の MAE・WAPE が小さく、予測可能な枠数が A 以上で、ローカル CPU で 1 日分の平均推論が 60 秒以内のものに限る。複数あれば検証期間の MAE が最小のものを優先する。気象・予定の追加や事前発行の判断は別途行う。

## 2026 年 12 月の実験結果

初回の比較で選んだ 05〜23 時の候補は **Chronos-3 Mini**。最終評価で A より MAE が 10.4% 小さく、比較できた 26 地点のすべてで MAE が下がった。B は検証期間に A を上回れなかった。00〜04 時は最終評価の共通 3,900 枠で Chronos の MAE が 4.56、A が 1.07 だった。深夜帯に主評価の結論を当てはめない。

| モデル | 10 月 MAE | 10 月 WAPE | 11/1〜12/5 MAE | 11/1〜12/5 WAPE | 最終期間の平均誤差（予測−実測） | 最終期間の予測枠数 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 前週値 | 76.24 | 28.37% | 84.15 | 35.69% | +9.57 | 15,808 |
| A 同曜日平均 | 63.68 | 23.70% | 69.52 | 29.48% | +21.31 | 17,556 |
| B 人流ラグ | 64.08 | 23.84% | 69.05 | 29.28% | +20.31 | 17,556 |
| Chronos-3 Mini | 57.21 | 21.29% | 62.30 | 26.42% | +1.67 | 17,575 |

- MAE は 1 地点・1 時間あたりの絶対誤差平均、WAPE は絶対誤差合計を実測合計で割った割合。実測合計がゼロなら WAPE は未定義。予測枠数には実測未着も含む。
- 10 月は 15,903 枠から原本なし 513、注記なし終日ゼロ 247 を除いた 15,143 枠で比較。最終期間は 17,955 枠から原本なし 1,026、注記なし終日ゼロ 627、モデルの出力がそろわない 1,482 を除いた 14,820 枠で比較した（有効な実測の 90.9%）。地点 20 は最終期間に有効な実測がなく、地点別の精度は未定義。
- 前週値の欠測による偏りを確認するため、最終期間の有効な実測 16,302 枠で A と Chronos だけを再集計しても、MAE は順に 70.79 と 64.04 だった。
- Xeon Platinum 8259CL、Linux、Chronos の CPU スレッド数 1。66 日分の CPU 時間は前週値 0.11 秒、A 0.28 秒、B は A に加えて 0.70 秒。Chronos は初期化 10.35 秒、推論 71.04 秒（推論の経過時間 129.02 秒、1 日平均 1.95 秒）。読込・集計を含む全体のピーク RSS は 888 MiB、経過時間は 146.66 秒。他のローカル処理と並行して計測した。既存環境を利用し、外部推論の課金や追加リソースの作成はない。

## 再現手順

リポジトリのルートで実行する。Stage 1 は合成入力のみで、重みや追加パッケージは不要。実データの検証には [照合済みのローカル版](forecast-data.md#手元の版を照合する) と Python 3.13（計測時 3.13.18）を使った。基準モデルのみなら DuckDB を導入し、最後のコマンドから `--chronos-revision` とその値を外す。

```sh
python3 -m venv .artifacts/forecast-env
PY=.artifacts/forecast-env/bin/python
"$PY" -m pip install duckdb==1.5.1
"$PY" -m pip install torch==2.12.0 --index-url https://download.pytorch.org/whl/cpu
"$PY" -m pip install chronos-forecasting==3.0.0 transformers==5.14.1
revision=5cb6b99d5bc3d8c2817dd54045e683835aba4746
mkdir -p .artifacts/chronos
for file in config.json model.safetensors; do
  curl -fsSL "https://huggingface.co/amazon/chronos-3-mini/resolve/$revision/$file" -o ".artifacts/chronos/$file"
done
input='.artifacts/real-2026-full/fabric-v2/tables/fact_pedestrian_hourly/*.parquet'
OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 HF_HUB_OFFLINE=1 "$PY" -m tools.forecast.backtest \
  --input "$input" --output .artifacts/forecast-run --chronos-revision "$revision"
```

- 専用 worktree から実行する場合は原本のあるディレクトリを `input` に絶対パスで指定する。重みと設定は読込前に SHA-256 で検証する。別の保存場所は `CHRONOS_MODEL_DIR` で指定できる。
- `manifest.json` は入力・実装のハッシュ、モデル版、実験条件、日別の学習期間と重み、処理時間を記録する。`predictions.csv` は 42,768 枠の明細、`metrics.json` は期間・時間帯・地点別の指標。再実行は別の出力先を使う。異なる CPU やライブラリ間の浮動小数点の完全一致は保証しない。
- 実行 ID は `cccb4664aa5c40337af4badb106d93c4eb6f9c3238ba9ebfb3ccceb31d9c782d`。出力の SHA-256 は明細が `326ab8457ef10b33a1d60ec27bc0ebce3ccb5022d7e870f8b6690c17e0fef1ac`、指標が `1faeb8257d29fe52ce1e9242860907dd2da36c8c098dd1d40b28caa94ba74ac9`。
- [#26](https://github.com/nuance-sudo/buri-hackathon/issues/26) の予報・予定の結合と発行時点の境界テスト、実際の事前発行と照合は後続。気象の実測や訂正後の予定を予測入力に使わない。
