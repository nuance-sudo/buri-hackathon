# Chronos-3 Small の行事ステアリング実験

[#31](https://github.com/nuance-sudo/buri-hackathon/issues/31) の探索試験。日次発行や台帳は変更しない。

## 結果と判断

両方を入力すると通常より MAE が 9.1% 下がった。前年実績の文に行事の説明を加えた効果は平均 0.71 人の改善にとどまる。既存の前年補正は 4 行事すべてで両方を入力した方式を上回った。今回は日次の前年補正を維持し、行事の追加収集は見送る。

| 方式 | MAE（人） | WAPE | バイアス（予測−実測、人） | ピーク時刻のずれ（時間） |
| --- | ---: | ---: | ---: | ---: |
| 通常 | 130.49 | 38.26% | −96.64 | 2.54 |
| 前年補正 | 101.07 | 29.64% | −45.97 | 2.14 |
| 行事 | 143.93 | 42.21% | −39.79 | 2.68 |
| 前年 | 119.32 | 34.99% | −79.99 | 2.42 |
| 両方 | 118.60 | 34.78% | −77.12 | 2.39 |

MAE は 1 地点・1 時間あたりの絶対誤差平均。WAPE は絶対誤差の合計を実測合計で割った割合。ピークは地点日ごとの 05〜23 時台の最大値（同値は最初の時台）で、時刻差の絶対値を 431 地点日で平均した。

| 行事別 MAE（人） | 通常 | 前年補正 | 行事 | 前年 | 両方 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 山王まつり | 204.04 | 152.17 | 196.45 | 184.34 | 181.79 |
| 北日本新聞納涼花火 | 91.00 | 75.80 | 90.98 | 85.20 | 84.32 |
| おわら風の盆 | 74.81 | 58.87 | 115.69 | 67.28 | 67.16 |
| 富山マラソン | 116.05 | 99.57 | 123.69 | 114.37 | 117.64 |

両方を入力した方式は通常に 16 日中 14 日で勝ち、前年補正に勝ったのは 2026 年 6 月 2 日のみ。前年の変化を指定できた 273 地点日の 4 時間（1,092 枠）で、通常・前年補正・両方の MAE は 335.55、220.41、244.01 人。残り 7,097 枠では 98.93、82.71、99.31 人だった。

テキストでは 4 時間を一つの変化量に圧縮し、前年補正には各時台の値を使った。入力情報の細かさが異なるので、自然言語そのものの優劣は判定できない。そこで追加の対照として、history の文に記した符号付き比率に入力 28 日間の値幅を掛け、同じ 4 時間だけ通常予測に加算した。負値は 0 に制限し、ほかの枠は通常値を維持した。全 8,189 枠で MAE 116.11 人、WAPE 34.05% となり、この単純な数値加算も両方を入力した方式を上回った。

## 比較条件

[前年補正の比較](forecast-daily.md#年次行事の翌日予測)と同じ富山市 AI カメラ人流データを加工した。2025・2026 年の山王まつり、北日本新聞納涼花火、おわら風の盆、富山マラソンの計 16 日、27 地点、05〜23 時台（JST）を対象に、実測が揃わない 19 枠を除いた 8,189 枠を共通に評価した。通行量は延べ通過数。実測と入力用表の対象日・地点・時台の一致を照合した。

対象日を D とし、D−29 から D−2 までの 28 日分を地点ごとに入力する。欠測・終日ゼロは空欄とし、有効日の時間別ゼロは保持する。48 時間の予測の後半を使う。花火の日の 17 時前は全方式で通常予測を使う。

| 方式 | 入力と処理 |
| --- | --- |
| 通常 base | 人流のみ。Small の中央値を 0 以上に制限 |
| 前年補正 rule | 通常に前年の同会期の各時台と通常日の差の半分を加え、負値は 0。比較不足なら通常 |
| 行事 event | 行事を説明する英文と一時的な増加を指定。山王 15〜21 時台、おわら 16〜22 時台、花火 17〜23 時台、マラソン 07〜14 時台。全地点共通の仮説 |
| 前年 history | 地点別に前年補正量の平均の絶対値が最大の連続 4 時間を選ぶ。同値なら早い方。増減の方向と大きさを英文で指定 |
| 両方 both | history と同じ文の前に event の行事説明を加える。時刻と変化量は history と同じ |

前年の変化量は入力 28 日間の最大値と最小値の差に対する比率で、小数第 1 位に丸めた。比較できる 4 時間がない、入力の値幅がゼロ、丸め後の変化量がゼロのときは history と both ともに通常を使う。例えば前年の補正量の平均が +100、入力の値幅が 500 なら、上昇幅は 0.2 とする。対象日 17〜20 時台なら予測開始を 0 とした位置は 41〜44。

[Chronos-3 のテキスト入力](https://huggingface.co/amazon/chronos-3-small)のうち、LLM による変換を定型文で代替し、英文と位置を含む `level_shift` を `ForecastTexts` として渡した。外部 LLM の利用や告知原文の自動解釈は行っていない。全方式で系列間学習・対称平均・アップサンプリング・整数丸めを無効化した。テキストを使うと対称平均が無効になるため、通常も合わせた。日次運用値や旧 Mini の数値とは直接比較できない。

当時の公表時刻・取得版を再現しておらず、行事の選定と前年補正手法にも同じ期間を使っている。気象、交通、休日、開催条件の変更は未投入。通常日や未知の行事への効果は未検証。

## 再現手順

[実験コード](../tools/forecast/steering.py)は Python 3.12、CPU 2 スレッドで実行した。重みと入力ファイルは Git 管理外。以下の 2 ファイルはローカルの集計済みデータを使用する。

- `event-repeat/flow.npz` は ISO 日付配列 dates と日付順・地点 01〜27 順・時台順の整数配列 flow（欠測 −1）。SHA-256 は `88fd9dcf41ee1fa27cfd2b3ac2c435520cfa197cb0eaec7d976675d9b71b0651`。
- `forecast-annual/four-events.csv` は date、series_id、location_id、hour、observed、adjustment を使用。adjustment は負値の切り上げ前の前年補正量で空欄は比較不足。旧モデルの予測列は使わない。SHA-256 は `baed239ca1eb7bbc77abc96d70d71dcda926e63604c1194684b331d4e8d04c97`。

```sh
uv venv --python 3.12 .venv
uv pip install --index https://download.pytorch.org/whl/cpu 'torch==2.12.0+cpu' \
  chronos-forecasting==3.0.0 transformers==5.14.1 numpy==2.5.5 pandas==3.1.2
mkdir -p .artifacts/small .artifacts/qwen
for f in config.json model.safetensors; do
  curl -fsSL "https://huggingface.co/amazon/chronos-3-small/resolve/807c03969daac1d7048aa2af2b7dadcee11d4747/$f" -o ".artifacts/small/$f"
done
for f in config.json model.safetensors tokenizer.json tokenizer_config.json; do
  curl -fsSL "https://huggingface.co/Qwen/Qwen3-Embedding-0.6B/resolve/97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3/$f" -o ".artifacts/qwen/$f"
done
DATA="$(git worktree list --porcelain | sed -n '1s/^worktree //p')/walkthrough"
export HF_HUB_OFFLINE=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 TOKENIZERS_PARALLELISM=false
run_steering() {
  .venv/bin/python -m tools.forecast.steering "$DATA/event-repeat/flow.npz" \
    "$DATA/forecast-annual/four-events.csv" .artifacts/small .artifacts/qwen .artifacts/results "$@"
}
run_steering --encode-only
run_steering --resume
python -B -m unittest tools.forecast.test_steering tools.forecast.test_steering_metrics
```

Qwen は bfloat16、Small は float32。メモリを抑えるためライブラリ 3.0.0 の内部メソッド `_embed` で同じ文の埋め込みを再利用する。更新時は入力形式とキャッシュの互換性を再確認する。出力は方式別・行事別・日別の summary.json、文と位置の prompts.json、共通枠の predictions.csv。

`--encode-only` は埋め込みの保存で終了する。`--resume` は同じ出力先の計算済み埋め込みと方式ごとの予測 CSV を再利用する。重みやライブラリを変えたら新しい出力先を指定する。
