# 翌日版と当日午後版の運用

[日次予測](forecast-daily.md)の追加検証。日々の取得・推論・保存・照合はすべて AWS 東京で行う。ローカルで学習して固定した気象補正係数と、ビルド時に固定したモデルを使用する。手元の PC や Studio の起動は不要。

## どの値を見るか

| 日本時間 | 実行する処理 | 対象日と出力 |
| --- | --- | --- |
| 01:10、03:10、08:10 | CPU Lambda で前日までの人流を取得し、当日予測と照合を更新 | 当日のまだ始まっていない時間 |
| 12:10 | 同じ CPU Lambda で朝のアメダスと午後の降水予報を取得 | 当日 13〜23 時台の `intraday/YYYY-MM-DD/gold_afternoon.json` の `latest` |
| 18:00 | Step Functions から一時 GPU を確保し、Chronos-3 Base と Strands Decider を順に実行 | 翌日の `day-ahead/YYYY-MM-DD/gpu.json` に翌日版の基準候補となる人数と告知の分類 |
| 21:10、22:10 | CPU Lambda で初回版・降水版・追加版の未発行分を処理 | 翌日の同ディレクトリの `gold_outlook.json` の `latest` |

上の時刻は起動予定。実際の発行時刻は各ファイルに記録する。CPU は 6 回とも日次処理の共通入口を使う。前日の人流が朝に届いても、当日途中のカメラ実測を受信したとはみなさない。午後版がない場合は既存の当日予測を参照する。

### 翌日版

- GPU は [CPU が用意した](../src/passages/gpu.ts)直近 28 日分の人流を使い、当日と翌日の 48 時間を推論し、後半 24 時間の中央値を保存する。初回版が既にあれば同じ締切を使う。18 時と 21 時の入力が一致すれば Base を優先する。履歴がない地点は欠測とする。
- CPU が [2026 年](https://burikaigi.dev/2026/)と[2027 年](https://burikaigi.dev/)の公式告知を取得し、年・会場を確認した短い抜粋を GPU に渡す。Decider の役割は屋内外と参加形式の分類。BuriKaigi の両年で同じ項目に明確な違いが出たら、その年次加算を外す。欠測・不明時には開催予定・同会場・前年実績による既存の判断を維持する。告知だけで人数や開催可否を決めない。
- [降雪・積雪](snow-study.md)には Open-Meteo 経由の ECMWF IFS（前日 09 時初期値）と富山アメダスの前日 15 時の積雪を使う。降水補正済みの 05〜23 時台に限り、雪を含む倍率を降水だけの倍率で割って適用する。雪の条件がなければ倍率は 1。年次補正を採用する枠では行事を優先し、足し重ねない。
- GPU が失敗しても Mini による発行は独立して進む。追加版がなければ降水版、続いて初回版を参照する。一度発行した追加版を遅れて届いた GPU 結果で変更しない。[初回発行時の選択条件](forecast-daily.md#翌日版の基準モデル)に従い、降水・雪・年次補正の基準も固定する。

### 当日午後版

[朝の観測と午後予報](morning-weather.md)には富山アメダスと前日 21 時初期値の ECMWF IFS を使う。予報だけ、朝の観測だけでも使える範囲で補正する。両方欠けた場合はその時間の Chronos を保つ。全枠で補正できない場合や正午台を過ぎた場合は午後版を発行しない。

両方の降水情報がある時間には[駅構内・広場・屋根の内側など](weather-routes.md)で補正の強さを変える。さらに[富山駅地下道南口とマリエ富山西側](route-share.md)について、補正後の合計を保って 2 地点への配分を予測する。これは通過数の比率であり、同じ人がどちらの道を選んだかは特定できない。

照合時は `gold_model_metrics.json` の翌日分と `afternoon_13_23` を分ける。午後の 4 列は当日の Chronos、地点別気象、屋根などの環境、2 地点への再配分の順。比較は同じ地点・時台で実測と各予測がそろった枠に限定し、枠数と MAE・WAPE を併記する。

## 再現と配備

[雪の検証入力](snow-study.md)、朝・午後・地点別・経路別の各研究に使用した入力を用意する。次は非公開の作業ディレクトリを `DATA`、日次台帳を `LEDGER` に指定した例。係数の学習に予測対象日の実測は含めない。

```sh
export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1
python3 -m tools.forecast.snow_live train --input "$DATA/forecast-input.csv" \
  --cutoff 2026-03-31 --output "$LEDGER/day-ahead/snow-model.json"
python3 -m tools.forecast.pm_live train --input "$DATA/weather/train.csv" \
  --obsdl "$DATA/weather/obs"/2024-*.csv "$DATA/weather/obs"/2025-0[123].csv \
  --runs "$DATA/afternoon/raw" --strength "$DATA/roof/first.csv" "$DATA/roof/late.csv" \
  "$DATA/roof/spring/result/forecasts.csv" --route "$DATA/routes/paired-input.csv" \
  --output "$LEDGER/day-ahead/pm-model.json"
```

1. [日次 CPU の手順](forecast-daily.md)で 2 モデルも含めて状態 ZIP を更新する。S3 の旧版を保持し、ETag を条件に保存する。単発試験とハッシュの確認後に定期実行を有効にする。
2. [GPU 試験](gpu-lambda-trial.md)のイメージと[第 2 版の監視](gpu-guard.md)を確認する。下記で日次用イメージとテンプレートを作り、専用の非公開 ECR に固有のタグで登録する。

```sh
tar -C tools/gpu_lambda -cf - forecast.py forecast.Dockerfile |
  docker build --platform linux/amd64 -t toyama-gpu:daily -f forecast.Dockerfile -
python3 tools/gpu_lambda/flow_template.py > "$DATA/flow.json"
```

3. 東京の CloudFormation に `toyama-daily-flow` として登録する。パラメーターは `Image` に toyama-daily のダイジェスト URI、`Vpc` と `Subnets` に G6.xlarge を提供するゾーンのネットワーク、`TimerState` に DISABLED。IAM 作成権限を明示し、試験識別タグ Trial=daily-20270112 を設定する。
4. 対象日前日の 17〜22 時台に同名のステートマシンを空の JSON オブジェクトで試す。S3 の新しい版と GPU 一時スタックの削除を確認してから TimerState を ENABLED にする。GPU 用スケジュールは 2027 年 1 月 8 日まで。最終予測対象は 1 月 9 日、照合は 12 日まで。13 日 01 時の退避・撤収対象に両スタックと追加イメージが含まれることを確認する。

## 失敗時の確認

[制御用 Lambda](../tools/gpu_lambda/controller.py)は、発行済みなら確保前に終了する。東京の G/VT 枠が 4 vCPU で監視が有効なときだけ 1 台分を要求する。実行ごとに作る空の ECR リポジトリには監視用の時刻タグを記録し、共通の推論イメージは別に保持する。GPU 関数は S3 や外部 API にアクセスしない。

成功時も失敗時も一時スタックを撤収し、消滅を確認してから空のリポジトリを消す。監視は 2 分ごとに動作し、確保待ち 30 分、確保後 10 分で警告、15 分で撤収要求、更新から通算 45 分を上限とする。削除完了までの時間は別途かかる。手動でステートマシンを止めると撤収処理を通らないため、失敗時は実行履歴、CloudFormation イベント、容量プロバイダー、管理対象インスタンスと監視ログを確認する。定期実行の停止は両方の予定を無効化し、進行中の撤収を見届ける。

気象データは気象庁および Open-Meteo / ECMWF IFS を加工。[利用条件](https://open-meteo.com/en/terms)と [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) に従う。個人の非商用研究に限定し、予報原本・告知抜粋・人流台帳は公開しない。
