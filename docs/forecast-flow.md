# 翌日版と当日午後版の運用

[日次予測](forecast-daily.md)の追加検証。日々の取得・推論・保存・照合はすべて AWS 東京で行う。ローカルで学習して固定した気象補正係数と、ビルド時に固定したモデルを使用する。手元の PC や Studio の起動は不要。

2026 年 12 月 14 日に `toyama-daily-flow` の `TimerState` を `DISABLED` にし、18 時の定期実行を停止した。GPU 上の Chronos-3 Base 推論と Strands Decider による告知分類は日次運用から外した。12 月 14 日分は Chronos-3 Mini で発行済み。GPU は手動でも起動しない。CPU での動作検証を経て、Small を同梱したイメージに切り替えた。[CPU Lambda の配備手順](forecast-daily.md#東京への配備と停止)

## どの値を見るか

| 日本時間 | 実行する処理 | 対象日と出力 |
| --- | --- | --- |
| 01:10、03:10、08:10 | CPU Lambda で前日までの人流を取得し、当日予測と照合を更新 | 当日のまだ始まっていない時間 |
| 12:10 | 同じ CPU Lambda で朝のアメダスと午後の降水予報を取得 | 当日 13〜23 時台の `intraday/YYYY-MM-DD/gold_afternoon.json` の `latest` |
| 21:10、22:10 | CPU Lambda で初回版・降水版・追加版の未発行分を処理 | 翌日の `day-ahead/YYYY-MM-DD/gold_outlook.json` の `latest` |

上の時刻は起動予定。実際の発行時刻は各ファイルに記録する。CPU は 6 回とも日次処理の共通入口を使い、切り替え後の初回版・補正版・当日版・午後版は Chronos-3 Small を基準にする。前日の人流が朝に届いても、当日途中のカメラ実測を受信したとはみなさない。午後版がない場合は既存の当日予測を参照する。

### 翌日版

- Chronos-3 Small は直近 28 日分の人流を使い、当日と翌日の 48 時間を推論し、後半 24 時間の中央値を保存する。履歴がない地点は欠測とする。
- BuriKaigi の年次補正は台帳の開催予定、同会場での前年開催、前年の実測に基づいて判断する。追加版では [OpenAI による告知分類](forecast-decider.md#日次運用の告知分類) で会場環境か参加形式に明確な差が出た場合に限り、加算を外す。[年次補正の条件](forecast-daily.md#年次行事の翌日予測)
- [降雪・積雪](snow-study.md)には Open-Meteo 経由の ECMWF IFS（前日 09 時初期値）と富山アメダスの前日 15 時の積雪を使う。降水補正済みの 05〜23 時台に限り、雪を含む倍率を降水だけの倍率で割って適用する。雪の条件がなければ倍率は 1。年次補正を採用する枠では行事を優先し、足し重ねない。
- 初回版の Small 推論が失敗した回は未発行とし、21:10 の未発行分を 22:10 に再試行する。追加版がなければ降水版、続いて初回版を参照する。発行済みの版はそのまま保持して照合する。[翌日版の基準モデル](forecast-daily.md#翌日版の基準モデル)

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

[日次 CPU の手順](forecast-daily.md)で 2 モデルも含めて状態 ZIP を更新する。S3 の旧版を保持し、ETag を条件に保存する。単発試験とハッシュの確認後に CPU の定期実行を有効にする。

最終予測対象は 2027 年 1 月 9 日、照合は 1 月 12 日まで。1 月 13 日 01 時の台帳の退避と撤収には、`toyama-daily` と `toyama-daily-flow` の両スタックおよび追加イメージを含める。

## 失敗時の確認

停止済みの GPU 側で進行中の処理が残っている場合は、監視と撤収の結果を確認する。[制御用 Lambda](../tools/gpu_lambda/controller.py)は、発行済みなら確保前に終了する。東京の G/VT 枠が 4 vCPU で監視が有効なときだけ 1 台分を要求する。実行ごとに作る空の ECR リポジトリには監視用の時刻タグを記録し、共通の推論イメージは別に保持する。GPU 関数は S3 や外部 API にアクセスしない。

成功時も失敗時も一時スタックを撤収し、消滅を確認してから空のリポジトリを消す。監視は 2 分ごとに動作し、確保待ち 30 分、確保後 10 分で警告、15 分で撤収要求、更新から通算 45 分を上限とする。削除完了までの時間は別途かかる。手動でステートマシンを止めると撤収処理を通らないため、失敗時は実行履歴、CloudFormation イベント、容量プロバイダー、管理対象インスタンスと監視ログを確認する。早期停止時は CPU の `ScheduleState` を `DISABLED` にし、GPU の `TimerState` が `DISABLED` であることを確認する。進行中の処理があれば撤収まで確認する。[既存の GPU 監視](gpu-guard.md)

気象データは気象庁および Open-Meteo / ECMWF IFS を加工。[利用条件](https://open-meteo.com/en/terms)と [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) に従う。個人の非商用研究に限定し、予報原本・保存済みの告知抜粋・人流台帳は公開しない。
