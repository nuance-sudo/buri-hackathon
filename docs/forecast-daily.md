# 翌日予測を発行し、実測の到着後に評価する

[予測の事前発行 #28](https://github.com/nuance-sudo/buri-hackathon/issues/28) のための短期運用。発行・照合はローカルと通常の CPU Lambda で同じ処理を実行する。[日次予測と午後の気象更新](forecast-flow.md)は東京の CPU Lambda で実行する。出典は[富山市 AI カメラ人流データ](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html)。台帳と原本は非公開で扱う。[東京のチーム限定地図](aws-preview.md)は、毎朝 08:40（JST）に専用の更新 Lambda が台帳を読み、前日までの実測と発行済み予測を反映する。[AWS 構成](adr/0008-aws-hackathon.md)のうち #45 の集計と #35 の版付き JSON 配信は引き続き検証する。

## 予測の時計と対象

日付は JST。例えば 12 月 13 日に 14 日分を発行するときは、12 日までの 28 日間に限定し、締切時点で取得済みの版を使う。終日ゼロで注記なし・障害・欠測は空欄、品質が正常な観測ゼロは 0 のままにする。前週同時刻、直近 4 週の同曜日同時刻の有効値平均、固定版 Chronos-3 Small の 3 モデルを並走させる。Chronos は当日と翌日の 48 時間を推論し、後半 24 時間を取り出す。夜間の予測も保存し、05〜23 時台と分けて集計する。これらを初回版として保存し、条件が揃う日に年次行事の補正版、降水予報を使った更新版も比較する。

| タイミング | 動作 |
| --- | --- |
| 翌日 01 時以降 | 直近 3 日分の未着データを新しい日から照会。取得済みは再取得せず、同じ地点日の次回確認を 1 時間以上空ける。取得中の通信再試行は最大 3 回。全体で約 100 秒までに打ち切り、途中の取得分を残す |
| 01〜22 時台 | [当日版](forecast-today.md) を更新。新しい入力がなければ再推論しない。開始済みの時台には発行しない |
| 12:10 | 当日 13〜23 時台の午後版を発行。朝の観測と午後の降水予報を使う |
| 21 時以降 | 翌日 27 地点 × 24 時間を各モデルで一度だけ発行。AWS では 21:10 に実行し、22:10 に未発行分を再試行する。過去日を指定して事前発行する機能はない。再実行は既存のハッシュを確認して保持する |
| 実測の公開予定以降 | 前日発行済みの対象日を 3 日間照合。未着、部分到着、訂正で版を分け、元の予測は保持する。例えば 14 日分は 15 日 01 時以降に評価できる |

## ローカルで始める

[日次収集](passages-update.md) の台帳と原本を直近 28 日分、[CPU 推論環境](forecast-backtest.md#再現手順) と [Small のモデルファイル](#small-のモデルファイル) を用意する。Node.js と Linux の flock を使う。1 つの台帳を管理する取得処理は同時に 1 つにする。既存の当日版監視から切り替える場合は、当日版の監視を終えてから日次版を起動する。

```sh
npm run build
export CHRONOS_PYTHON="$PWD/.artifacts/forecast-env/bin/python"
export CHRONOS_MODEL_DIR="$PWD/.artifacts/chronos-small"
npm run forecast:daily -- --root .artifacts/passages --offline
npm run forecast:daily -- --root .artifacts/passages --watch --through 2027-01-09
```

- 既定は単発。初日だけ 21 時前に発行するには単発で `--issue-now` を指定する。夜も初回版は再発行しない。降水予報付きの更新版が未発行なら追加を試みる。`--offline` は公開サイトへの照会を止める。別途提供された当日入力は `--hourly-dir` で受け取る。
- `--watch` は 15 分おき。最終予測対象日を `--through` で指定し、その 3 日後まで照合する。端末の割り込みで停止。Studio 停止中は動かない。再開は同じ台帳とコマンドを使う。未発行の過去日に遡らない。
- 実行結果の JSON の errors と標準エラーを確認する。長時間の Retry-After や 429 の繰り返しでは台帳直下の network-paused.json を残し、その後も外部照会を止める。再開は指定の待機時間と配布元の状態を確認し、記録を台帳外へ退避した後に行う。未着と訂正の追加取得は監視を停止して [日次収集の手順](passages-update.md) で行う。

台帳の `day-ahead/YYYY-MM-DD/gold_forecast.json` に対象日、締切・発行時刻、入力 ID、各原本の取得時刻・ハッシュ、モデル版と全予測を保存する。ファイルのハッシュは破損検知用。同じディレクトリの `evaluations/<版ID>/` に下記を保存する。過去検証・当日版と区別し、実績日数は前日発行のある対象日だけを数える。

- `gold_forecast_evaluation.json` は地点・時台・モデル別に実測値、絶対誤差、先行時間（分）、品質、全モデルの共通評価可否を記録する。
- `gold_model_metrics.json` は日別のモデル別・地点別集計。24 時間、05〜23 時、それぞれの共通枠を分ける。matched_coverage は評価可能枠数を対象枠数で割った割合。WAPE は絶対誤差合計を実測合計で割った割合。実測合計ゼロでは null。
- `manifest.json` に評価した時刻とハッシュを保存する。観測や発行済み予測が同一なら再実行で評価版を増やさない。

[公開告知の分類](forecast-decider.md#日次運用の告知分類) は CPU Lambda の追加版だけで利用する。ローカルの予測や通常の非保存試験で OpenAI API は呼び出さない。

## 翌日版の基準モデル

2026 年 12 月 14 日に 18 時の GPU 定期実行を停止した。12 月 14 日分は Chronos-3 Mini で発行済み。新規発行には CPU での動作検証を通過した Small を採用する。AWS では Small を同梱した CPU Lambda イメージで非保存試験を行い、台帳が変わらないことを確認して CPU の定期実行を再開した。[日次運用](forecast-flow.md)

- このソースで新規発行する初回版は、同日の `gpu.json` が保存済みでも Chronos-3 Small を必須とする。初回版の `primary_model` には `chronos_small` を記録し、`chronos_metadata` に CPU 推論の情報を保存する。Small の推論に失敗した回はエラーを記録し、初回版は未発行のままにする。21:10 に未発行だった場合は 22:10 に再試行する。
- 初回版は前週同時刻、直近 4 週の同曜日同時刻の平均、Small の 3 モデルで、年次行事の対象日は行事補正を加える。降水版の多地点予測、夜間と予報欠測時の値、雪の倍率、前年行事の加算は初回版の基準モデルを使う。当日版・午後版は、朝に届く前日分の実測を取り込む Small を使う。新しい午後版の発行時に当日版が旧 Mini のままなら発行を見送る。
- 12 月 14 日分など発行済みの版はそのまま保存し、読み取りと実測照合を続ける。過去に Base を採用した版は `models.chronos_base` と `gpu_sha256` を手掛かりに同日の `gpu.json` を照合する。初回版に含めた Base と GPU 保存分は重複計上せず、Base の先行時間は GPU で発行した時刻から計算する。

### Small のモデルファイル

日次処理と CPU Lambda のビルドでは、`amazon/chronos-3-small` のリビジョン `807c03969daac1d7048aa2af2b7dadcee11d4747` を使う。`CHRONOS_MODEL_DIR` に `config.json` と `model.safetensors` の実ファイルを収めたディレクトリを指定し、SHA-256 を確認する。過去の Python 検証を再現するときは、別のディレクトリに用意した Mini を指定する。[過去検証の再現手順](forecast-backtest.md#再現手順)

```sh
export CHRONOS_MODEL_DIR="$PWD/.artifacts/chronos-small"
mkdir -p "$CHRONOS_MODEL_DIR" || exit
revision=807c03969daac1d7048aa2af2b7dadcee11d4747
for file in config.json model.safetensors; do
  curl -fsSL "https://huggingface.co/amazon/chronos-3-small/resolve/$revision/$file" \
    -o "$CHRONOS_MODEL_DIR/$file" || exit
done
(
  cd "$CHRONOS_MODEL_DIR" || exit
  sha256sum --check <<'SUMS'
a250272645e33769f07cd73f9c4abd369c95abad4f6dc07f1481bf0f6ea8dd5b  config.json
db823149c223b1c164acac77a93ad1878589a5ba95d89d74ca56c6f2e97dd6d4  model.safetensors
SUMS
)
```

## 降水予報付きの更新版

2026 年 12 月 17 日の変更で、降水版は Chronos-3 Small による多地点同時予測と地点別倍率を使う。比較結果と採用理由は [ADR 0008](adr/0008-aws-hackathon.md#日次予測モデルの統一) を参照。[従来の併用版](forecast-rain.md) は過去検証用に残す。

- 初回の人流入力と締切を再現する。[Open-Meteo の気象庁 MSM](https://open-meteo.com/en/docs/single-runs-api) から富山駅周辺の代表点の時間降水量を取得し、前日 15 時、12 時、9 時 JST 初期値の順に利用可能な 1 版を選ぶ。実際に前日中に取得できた値だけを使う。時台の終わりに対応する値を使い、1 mm 以上はモデル入力では 1 とする。降水確率とは異なる。
- 05〜23 時台の降水予報がある枠では、有効な履歴のある地点を一つの多変量系列として推論する。28 日分の人流は対象日の 2 日前まで。曜日番号・土日祝フラグ・時間降水量の予報は人流の履歴に加え、発行日と対象日の 48 時間にも指定する。発行日の降水には、その前日中に保存済みの予報だけを使う。欠測はゼロに置換しない。後半 24 時間の中央値に、[過去の降水反応から求めた倍率](forecast-rain.md) を掛ける。雪と行事は[追加版](forecast-flow.md)で扱う。
- `chronos_weather` は 0〜4 時台と予報欠測の枠で Chronos 単体を維持する。人流の予測不能は空欄を維持する。`latest` は年次行事の対象地点・時台だけ行事補正を優先し、それ以外は `chronos_weather` を使う。二重に補正しない。
- 予報原本は対象日ディレクトリの `weather-run.json`、更新版は `gold_weather.json` に一度だけ保存する。更新版には実際の発行時刻、初回版・モデル・予報のハッシュ、各枠の採用方法が入る。先行時間も更新版の発行時刻から数える。年次版を含め、初回版を上書きしない。
- 全版の予報が未着なら `weather.status=no_forecast`。通信・推論の失敗は `errors` に残る。初回版は保持し、同じ日の次の実行で更新版を再試行する。更新版がなければ行事対象には `chronos_event`、通常時には初回版の `primary_model` に対応する行を参照する。旧版で指定がない場合は `chronos_mini` を使う。破損した更新版がある場合は照合を止め、S3 の検証済みの版から復旧する。
- 出典は Open-Meteo と気象庁。時間の対応付け・地点補正を実施。[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) と [API の利用条件](https://open-meteo.com/en/terms) に従い、今回は個人の非商用研究に限る。展示利用は #30 で別途確認する。

### 気象モデルの準備

[人流の CSV と予報版の台帳](forecast-rain.md#予報版と入力)、[内閣府の祝日 CSV](https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html) を用意する。係数の準備には Python 3.13、pandas 2.3.3、NumPy 2.2.6 を使用。日次の降水版は初回版と同じ `CHRONOS_PYTHON` と重みを使う。係数ファイルがなければ降水予報を取得せず、初回版を維持する。

```sh
export RAIN_PYTHON=python3
mkdir -p .artifacts/passages/day-ahead
"$RAIN_PYTHON" -m tools.forecast.prepare_weather \
  --input input.csv --rain rain.csv --rain-ledger rain.runs.json \
  --holidays cabinet-holidays.csv \
  --first 2026-12-14 --last 2027-01-09 --cutoff 2026-12-12 \
  --output .artifacts/passages/day-ahead/weather-model.json
"$RAIN_PYTHON" -m unittest tools.forecast.test_prepare_weather tools.forecast.test_pm_live
```

係数は対象期間の初日より 2 日以上前を締切に一度だけ計算し、運用中は固定する。出力先は新規ファイルを指定する。新形式は `toyama-chronos-weather-v2`。既存の `toyama-rain-combined-v1` も読める。旧形式の木モデル・過去の人流・前年ラグは使用しない。過去の予報は発行時の台帳を優先し、保存がなければ締切までの同梱履歴を使用する。新しい降水版には `weather_version` と設定ファイルのハッシュを保存する。発行済みの旧版はそのまま保つ。

## 年次行事の翌日予測

開催予定と前年実績を照合できた日だけ、翌日発行に比較用の `chronos_event` を追加する。加算先は初回版の `primary_model` とする。当日更新は変えない。以下は補正できる期間であり、将来の開催を保証するものではない。

| 行事 | series_id | 対象日 | 補正する時台（JST）・地点 |
| --- | --- | --- | --- |
| [山王まつり](https://www.toyamashi-kankoukyoukai.jp/event/sannoumatsuri/) | `sanno` | 5 月 31 日〜6 月 2 日 | 05〜23・全地点 |
| [北日本新聞納涼花火・富山会場](https://www.toyamashi-kankoukyoukai.jp/event/kitanihon-shinbun-hanabi/) | `fireworks` | 8 月 1 日 | 17〜23・全地点 |
| [おわら風の盆](https://www.yatsuo.net/kazenobon) | `owara` | 9 月 1〜3 日 | 05〜23・全地点 |
| [富山マラソン](https://www.toyamamarathon.com/about/) | `marathon` | 11 月の第 1 日曜 | 05〜23・全地点 |
| [BuriKaigi 2027](https://burikaigi.dev/) | `burikaigi` | 2027 年 1 月 8・9 日 | 09〜19・市民プラザ前（14）と NPC 駐車場前（15） |

年次台帳の各版に会場 `venue_id` と参加形式 `participation_id` を同じ基準で記録する。一方の年にしか値がない項目や不一致があれば前年加算を見送る。比較できないと判明した回は `comparable: false` を記録する。どちらかの回にこの指定があれば適用しない。両年とも省略した項目は、手動確認済みの旧台帳との互換性のため従来の判定を維持する。BuriKaigi の会場 ID は引き続き必須。初開催などは[地点別の比較版](forecast-events.md#初開催の地点別予測を通常版と比べる)で試す。

花火の会場やマラソンのコースは登録時に前年と比較できるか確認する。マラソンは前年の第 1 日曜に合わせる。前日の受付は対象外。

BuriKaigi は試験対象。日次の告知分類を停止し、台帳の開催予定と前年の実績で年次補正を判断する。[2024 年](https://toyama-eng.connpass.com/event/303732/)と[2025 年](https://toyama-eng.connpass.com/event/339471/)は射水市の富山県立大学で開催されたため、同じ富山国際会議場で開催された [2026 年](https://burikaigi.dev/2026/)の 1 月 9・10 日だけを参照する。金曜と土曜をそれぞれ対応させ、両年の記録に `"venue_id": "toyama-international-conference-center"` がある場合だけ補正する。対象の 2 地点 × 11 時間 × 2 日を通常版と比較する。過去の同会場での開催は 1 回分で、改善効果は未検証。

### 入力の用意

日次台帳と同じ形式の過年度の `bronze/` と、その隣の `annual-events.json` を使う。前者は[差分取得手順](passages-update.md)で作成する。各行事の前年会期の各日と、そこから 8 週前までの同曜日を含める。履歴と日次の台帳を分ける場合は次のように履歴の親ディレクトリを指定する。省略時は `--root` と同じ場所を探す。

```sh
npm run forecast:daily -- --root .artifacts/passages --annual-root .artifacts/annual-history --offline
```

次は 1 行事分の **合成例**。実際の開催告知ではない。開催を確認した前年版と、予測対象年の予定版を同じ配列に入れる。各年の公表・確認日時と出典を記録する。公表時刻が不明なら、その内容を確認した時刻を保守的な上限とし、当時の予告扱いにはしない。

```json
[
  {
    "series_id": "sanno", "date": "2026-05-31", "status": "held",
    "published_at": "2026-06-04T10:00:00+09:00", "fetched_at": "2026-06-04T12:00:00+09:00",
    "source": "https://example.org/2026/result", "exclude_dates": ["2026-04-05", "2026-05-06"]
  },
  {
    "series_id": "sanno", "date": "2027-05-31", "status": "scheduled",
    "published_at": "2027-05-01T10:00:00+09:00", "fetched_at": "2027-05-01T12:00:00+09:00",
    "source": "https://example.org/2027/schedule", "exclude_dates": []
  }
]
```

- `date` は会期初日。行事と年を固定し、変更は全項目を含む版を追記する。締切までに公表・取得済みの最新版を選ぶ。中止は `status: "cancelled"`、一部中止は `cancelled_days: [2]` のように 1 始まりの会期順を指定する。同年内の延期で定例日から動いた場合は補正を止める。翌年に延期した場合は元年の中止も登録する。
- `exclude_dates` は前年の比較から外す日付。[国民の祝日・休日](https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html)や他の行事日を含める。4 月 29 日〜5 月 5 日、8 月 13〜16 日、12 月 29 日〜1 月 3 日は自動で除外する。
- 実測は締切までに受領した版に限定。注記・終日ゼロ・一部時刻の欠測がある地点日は比較に使わない。前年の同じ会期順・地点・時刻で、その前 8 週の同じ曜日から直近 4 日（最低 3 日）の中央値を引き、差の半分を Chronos に足す。例えば前年の実測 500、通常 300、今年の Chronos が 350 なら、補正版は 450。負の予測は 0 に丸める。
- 対象外の時刻・地点と履歴不足の地点は Chronos の値を維持し、欠測は欠測のまま。全地点で履歴不足、予定がない、未確認、中止のときは初回版に行事補正を追加しない。入力破損や最新公表版の矛盾は日次結果の `errors` に残し、通常版を発行する。初回版への行事補正は後付けしない。
- `gold_forecast.json` の `annual_event` に行事 ID、会期順、地点別の時刻ごとの加算値、予定・実績と採用した入力を照合するハッシュを保存。実測到着後は通常版と同様に評価する。曖昧な同名行事や他会場には適用しない。CPU Lambda は状態 ZIP の `annual/` から予定表と前年台帳を読み取る。

### 採用根拠と限界

[富山市 AI カメラ人流データ](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html)を使い、2025・2026 年の 4 行事 16 日を再現した。固定版 Chronos-3 Mini に対象日の 2 日前までの 28 日間を入力し、48 時間の推論の後半を使った。全行事とも 05〜23 時台で比較し、花火の 05〜16 時台は通常版を維持した。MAE は 1 地点・1 時間あたりの絶対誤差の平均で、改善率は 1 − 補正後 MAE ÷ 通常版 MAE。

| 行事 | 地点時刻数 | Chronos MAE | 補正後 MAE | 改善率 |
| --- | ---: | ---: | ---: | ---: |
| 山王まつり | 3,078 | 200.65 | 146.13 | 27.2% |
| おわら風の盆 | 3,078 | 77.09 | 60.55 | 21.5% |
| 北日本新聞納涼花火・富山会場 | 1,026 | 92.49 | 76.71 | 17.1% |
| 富山マラソン | 1,007 | 121.89 | 106.93 | 12.3% |
| 合計 | 8,189 | 130.97 | 100.44 | 23.3% |

27 地点 × 16 日 × 19 時間から、実測を評価できない 19 件を外した。前年の比較ができない別の 19 件は無補正で評価した。全体の WAPE は 38.4% から 29.5% に下がり、16 日中 15 日で MAE が改善した。2025 年 6 月 2 日は 72.94 から 82.92 に悪化した。

山王まつりとおわら風の盆のうち、過去 2 年を使える共通 6,118 件では、前年の差の半分を加えた場合の MAE が 103.95、過去 2 年の平均差の半分を加えた場合が 104.76。差が小さく、前年のみで成立する方式を選んだ。

対象行事と手法の選択にも同じ期間を使った探索結果。過去の公表時刻や当時の原本の版は再現していないため、前日発行の実績には数えない。BuriKaigi や通常日を含む年間の改善率は未確認。

## CPU Lambda の事前検証

実 AWS の作成は事前の費用承認後に限定する。以下はローカル検証。x86_64 の Docker、[Small のモデルファイル](#small-のモデルファイル)、最新の AWS Emulator を使う。Studio ではビルドとイメージ検証の際に `export BUILD_NETWORK=sagemaker` を設定する。Docker に渡すビルド入力は限定しており、台帳や実データはイメージに含めない。

```sh
make setup-emulator
make verify-emulator
tools/aws-emulator/.venv/bin/python tools/daily_lambda/check_emulator.py
bash tools/daily_lambda/build.sh
python3 tools/daily_lambda/app.py .artifacts/passages .artifacts/seed.zip --annual-root .artifacts/annual-history
bash tools/daily_lambda/check_image.sh .artifacts/seed.zip 2027-01-09
make verify
```

[コンテナ](../tools/daily_lambda/Dockerfile) の内部で Python と Node.js を併用し、モデルと設定のハッシュを検査する。[専用の Emulator 検証](../tools/daily_lambda/check_emulator.py) は一時的なループバック環境に合成ファイルを投入し、S3 の読み書き、非保存試験、同一状態での再実行、古い ETag での書き込み拒否を確認する。Emulator の標準テレメトリーをこの検証では無効化する。実際の IAM、コンテナ起動、Scheduler はこの検証の対象外。

`--annual-root` には [行事の入力](#入力の用意)を準備したディレクトリを指定する。ZIP の `annual/` には `annual-events.json`、`bronze/receipts/<日付>/<地点>/*.json`、`bronze/originals/*.csv` だけを入れる。日次の `bronze/` と分けて保管し、再保存時も保持する。行事補正を使わない場合は省略できる。既存の ZIP を展開し直した場合は台帳内の `annual/` を自動で引き継ぐ。

イメージ検証の第 2 引数は最終予測対象日で、省略すると翌日までを確認する。単発試験の応答 `annual_profiles` は翌日から最終予測対象日まで（最大 366 日間）で、試験時点の開催予定と前年実績から補正を計算できた日、行事 ID、地点 ID、照合用ハッシュを示す。試験での将来日の計算は補正量の確認に限定し、台帳には発行しない。BuriKaigi 2027 は開催前に 1 月 8・9 日、地点 14・15 の両方をローカルと照合する。

## 東京への配備と停止

[CloudFormation テンプレート](../tools/daily_lambda/daily.yaml) は CPU 版 3,008 MB、タイムアウト 600 秒。EventBridge Scheduler は 01:10、03:10、08:10、12:10、21:10、22:10 JST。初回配備時は無効。Scheduler からの送信失敗は最大 1 回再試行、関数エラーの非同期再試行は 0 回。失敗時はキューに残り、SQS と CloudWatch Logs の保持は 7 日間。メール通知は設定しない。

既存の稼働環境でイメージだけを更新するときは、定期実行と重ならない時間を選ぶ。元のイメージのダイジェストと台帳の版を控え、既存テンプレートと `ImageUri` 以外のパラメーターを維持する。CloudFormation の変更セットが `Forecast` のコード更新だけで、置換なしと確認して適用する。下記の初回登録は省き、単発試験と台帳の版の照合を行う。失敗時は元のダイジェストに戻す。v1 の係数ファイルはそのまま使用できる。

1. 対象アカウントと東京の認証を確認する。同一アカウント・リージョンの非公開 ECR にイメージを push し、タグから取得したダイジェストを ImageUri として固定する。[Lambda の ECR 読み取り権限](https://docs.aws.amazon.com/lambda/latest/dg/images-create.html#images-create-permissions) を対象リポジトリで確認する。自動追加を使う場合、配備者には GetRepositoryPolicy と SetRepositoryPolicy も必要。
2. 下記の例は最終予測対象日を 1 月 9 日、最終照合日を 1 月 12 日に固定する。ローカル監視の更新処理と重ならないように、最新の台帳から新規の seed.zip を作る。非公開・暗号化・版管理ありの S3 に初回だけ登録する。台帳を初期化し直さない。
3. このソースのイメージを使った単発試験では発行済みの初回版・更新版とは分離して Small で推論し、外部取得・書き戻しを止める。戻り値の FunctionError がなく、forecast.primary_model が `chronos_small`、forecast.available が正、errors が空、committed が false であることを確認する。`annual_profiles` とローカル試験の結果を照合する。翌日分の降水予報を同梱した場合は `weather` のモデルハッシュ、予報初期時刻、有効枠数も照合する。定期実行の承認と試験に成功した場合に限り、ローカル監視を止めて台帳が試験前と同じ版であることを確認し、`ScheduleState` を `ENABLED` に更新する。台帳に差があれば更新を保留し、最新の S3 版を取得して差分を確認する。

```sh
export AWS_REGION=ap-northeast-1
aws sts get-caller-identity
aws cloudformation validate-template --template-body file://tools/daily_lambda/daily.yaml
aws cloudformation deploy --stack-name toyama-daily --capabilities CAPABILITY_IAM \
  --template-file tools/daily_lambda/daily.yaml \
  --parameter-overrides ImageUri="${IMAGE_URI:?}" Through=2027-01-09 \
    ScheduleState=DISABLED ScheduleEnd=2027-01-12T14:59:59.000Z
bucket=$(aws cloudformation describe-stacks --stack-name toyama-daily \
  --query 'Stacks[0].Outputs[?OutputKey==`Bucket`].OutputValue | [0]' --output text)
aws s3api put-object --bucket "$bucket" --key forecast/state.zip --if-none-match '*' --body .artifacts/seed.zip
aws lambda invoke --function-name toyama-daily-forecast --cli-read-timeout 630 \
  --cli-binary-format raw-in-base64-out --payload '{"action":"smoke"}' .artifacts/invoke.json
```

既存の `toyama-daily` を Small に切り替える場合は、CPU の `ScheduleState` を `DISABLED` にして処理の終了を待つ。既存の `Through` と `ScheduleEnd` を引き継ぎ、`ImageUri` を Small 同梱イメージのダイジェストに更新する。既存の `forecast/state.zip` を使って単発試験を行い、手順 3 の確認後に CPU の定期実行を再開する。短期運用の撤収処理は ECR のタグとダイジェストの一覧を照合する。新しいイメージを登録したら、撤収対象に追加し、削除を伴わない事前検査で確認する。

年次履歴を追加する移行では、定期実行を停止して処理の終了を待ち、まず新イメージへ更新する。最新の S3 版を展開して `--annual-root` で履歴を追加し、下記の条件付き保存と単発試験を行う。年次対応前のイメージは `annual/` を含む ZIP や 4 モデルの予測を読めない。障害時にイメージだけを旧版に戻さず、最新の発行済み予測を読める版で復旧する。

予定表は手動管理する。配備後に予定が変わった場合は定期実行を止め、実行中の処理がないことを確認する。S3 の最新 ZIP と ETag を同時に取得し、新しいディレクトリに展開する。`annual/annual-events.json` に改訂版を追記し、台帳全体を再梱包する。変更対象以外が同一であることを照合してから元の ETag を `--if-match` に指定して保存し、単発試験後に定期実行を再開する。

S3 では試験期間に限り、原本・台帳と結果を `forecast/state.zip` の 1 オブジェクトで管理する。展開後 384 MiB、圧縮後 128 MiB が上限。[実行処理](../tools/daily_lambda/app.py) は変更のある回だけ元の ETag を条件に一括保存する。競合時は最新の版から再試行する。時間切れ前に保存できなかった場合は元の S3 版が残る。障害時にはスタックの出力にあるキュー、ログと S3 の版を確認し、欠落や破損があれば自動実行を止めて検証済みの版から復旧する。ローカルに戻す場合も S3 の最新版を新規ディレクトリに展開してから再開する。

早期停止時は CPU の `ScheduleState` を `DISABLED` にし、[進行中の処理の終了](forecast-flow.md#失敗時の確認)を確認する。終了時刻を過ぎると新規の定期起動は止まる。スタック削除だけでは S3 と別途作成した ECR は残る。今回の短期運用では 2027 年 1 月 13 日 01 時に別の処理で台帳を退避し、予測専用のリソースを撤収する予定。S3 の旧版は非現行になって 7 日で失効する。保存費用が続くため、必要な結果の退避と保管期間を確認して整理する。

2026 年 12 月 13 日に確認した[東京の Lambda 単価](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSLambda/current/ap-northeast-1/index.json) で、CPU 版を 3,008 MB × 平均 60 秒 × 1 日 6 回 × 30 日で動かすと計算料は約 0.53 米ドル。全回 600 秒では約 5.29 米ドル。[東京の ECR](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonECR/current/ap-northeast-1/index.json) は標準保管で 1 GB 月あたり 0.10 米ドル。無料枠、再試行、手動実行、リクエスト料、S3、ログ、通信、税などを含まない概算であり、請求額の上限ではない。
