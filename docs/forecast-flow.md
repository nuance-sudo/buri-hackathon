# 翌日版と当日午後版の運用

[日次予測](forecast-daily.md)の追加検証。日々の取得・推論・保存・照合はすべて AWS 東京で行う。過去の実測と予報から計算して固定した気象補正係数と、ビルド時に固定したモデルを使用する。手元の PC や Studio の起動は不要。

2026 年 12 月 14 日に 18 時の定期実行を停止し、GPU 専用の `toyama-daily-flow` と [監視スタック](gpu-guard.md) `toyama-gpu-guard`、GPU 用の ECR イメージを削除した。GPU 上の Chronos-3 Base 推論と Strands Decider による告知分類は日次運用から外した。12 月 14 日分は Chronos-3 Mini で発行済み。GPU は手動でも起動しない。CPU での動作検証を経て、Small を同梱したイメージに切り替えた。[CPU Lambda の配備手順](forecast-daily.md#東京への配備と停止)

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

両方の降水情報がある時間には[駅構内・広場・屋根の内側など](weather-routes.md)で補正の強さを変える。午後版 v2 は富山駅地下道南口とマリエ富山西側も各地点の補正値をそのまま使う。旧 v1 の係数ファイルも読み取れるが、[旧版の再配分](route-share.md)は実行しない。新しい記録では `route_slots` は 0、`route_share` は null。

照合時は `gold_model_metrics.json` の翌日分と `afternoon_13_23` を分ける。午後の比較列は当日の Chronos、地点別気象、屋根などの環境の 3 列。旧版の発行分には再配分を含む 4 列を保つ。比較は同じ地点・時台で実測と各予測がそろった枠に限定し、枠数と MAE・WAPE を併記する。

## 再現と配備

[雪の検証入力](snow-study.md)、朝・午後・地点別の各研究に使用した入力を用意する。次は非公開の作業ディレクトリを `DATA`、日次台帳を `LEDGER` に指定した例。係数の学習に予測対象日の実測は含めない。

```sh
export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1
python3 -m tools.forecast.snow_live train --input "$DATA/forecast-input.csv" \
  --cutoff 2026-03-31 --output "$LEDGER/day-ahead/snow-model.json"
python3 -m tools.forecast.pm_live train --input "$DATA/weather/train.csv" \
  --obsdl "$DATA/weather/obs"/2024-*.csv "$DATA/weather/obs"/2025-0[123].csv \
  --runs "$DATA/afternoon/raw" --strength "$DATA/roof/first.csv" "$DATA/roof/late.csv" \
  "$DATA/roof/spring/result/forecasts.csv" \
  --output "$LEDGER/day-ahead/pm-model.json"
```

[日次 CPU の手順](forecast-daily.md)で 2 モデルも含めて状態 ZIP を更新する。S3 の旧版を保持し、ETag を条件に保存する。単発試験とハッシュの確認後に CPU の定期実行を有効にする。

最終予測対象は 2027 年 1 月 9 日、照合は 1 月 12 日まで。1 月 13 日 01 時に台帳を退避し、`toyama-daily` スタックと予測専用の S3、ECR を撤収する予定。撤収用 Lambda の登録内容と権限は CPU 構成に合わせ、GPU 撤収後に削除を伴わない事前検査を実施した。OpenAI のシークレットは撤収対象外。

## 失敗時の確認

CPU Lambda の実行ログと失敗キューを確認する。翌日の初回版が未発行なら 22:10 に再試行する。告知分類だけに失敗した場合は、予定表と前年実績による判定を維持する。処理を早期停止するときは [CPU の定期実行を無効化](forecast-daily.md#東京への配備と停止) し、進行中の処理が終了してから台帳を確認する。

気象データは気象庁および Open-Meteo / ECMWF IFS を加工。[利用条件](https://open-meteo.com/en/terms)と [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) に従う。個人の非商用研究に限定し、予報原本・保存済みの告知抜粋・人流台帳は公開しない。
