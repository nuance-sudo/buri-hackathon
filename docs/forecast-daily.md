# 翌日予測を発行し、実測の到着後に評価する

[予測の事前発行 #28](https://github.com/nuance-sudo/buri-hackathon/issues/28) のための短期運用。発行・照合はローカルと通常の CPU Lambda で同じ処理を実行する。GPU 用の実行基盤や常駐エンドポイントは使わない。出典は[富山市 AI カメラ人流データ](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html)。台帳と原本は非公開で扱う。[AWS 構成](adr/0008-aws-hackathon.md)のうち #45 の集計、地図への配信と #35 の画面は別途検証する。

## 予測の時計と対象

日付は JST。例えば 12 月 13 日に 14 日分を発行するときは、12 日までの 28 日間に限定し、締切時点で取得済みの版を使う。終日ゼロで注記なし・障害・欠測は空欄、品質が正常な観測ゼロは 0 のままにする。前週同時刻、直近 4 週の同曜日同時刻の有効値平均、固定版 Chronos-3 Mini の 3 モデルを並走させる。Chronos は当日と翌日の 48 時間を推論し、後半 24 時間を取り出す。夜間の予測も保存し、05〜23 時台と分けて集計する。気象・イベント・経路配分の研究モデルは今回の定期処理に含めない。

| タイミング | 動作 |
| --- | --- |
| 翌日 01 時以降 | 直近 3 日分の未着データを新しい日から照会。取得済みは再取得せず、同じ地点日の次回確認を 1 時間以上空ける。取得中の通信再試行は最大 3 回。全体で約 100 秒までに打ち切り、途中の取得分を残す |
| 01〜22 時台 | [当日版](forecast-today.md) を更新。新しい入力がなければ再推論しない。開始済みの時台には発行しない |
| 21 時以降 | 翌日 27 地点 × 24 時間を各モデルで一度だけ発行。過去日を指定して事前発行する機能はない。再実行は既存のハッシュを確認して保持する |
| 実測の公開予定以降 | 前日発行済みの対象日を 3 日間照合。未着、部分到着、訂正で版を分け、元の予測は保持する。例えば 14 日分は 15 日 01 時以降に評価できる |

## ローカルで始める

[日次収集](passages-update.md) の台帳と原本を直近 28 日分、[CPU 推論環境](forecast-backtest.md#再現手順) を用意する。Node.js と Linux の flock を使う。1 つの台帳を管理する取得処理は同時に 1 つにする。既存の当日版監視から切り替える場合は、当日版の監視を終えてから日次版を起動する。

```sh
npm run build
export CHRONOS_PYTHON="$PWD/.artifacts/forecast-env/bin/python"
export CHRONOS_MODEL_DIR="$PWD/.artifacts/chronos"
npm run forecast:daily -- --root .artifacts/passages --offline
npm run forecast:daily -- --root .artifacts/passages --watch --through 2027-01-09
```

- 既定は単発。初日だけ 21 時前に発行するには単発で `--issue-now` を指定する。その日の夜の版は追加発行しない。`--offline` は公開サイトへの照会を止める。別途提供された当日入力は `--hourly-dir` で受け取る。
- `--watch` は 15 分おき。最終予測対象日を `--through` で指定し、その 3 日後まで照合する。端末の割り込みで停止。Studio 停止中は動かない。再開は同じ台帳とコマンドを使う。未発行の過去日に遡らない。
- 実行結果の JSON の errors と標準エラーを確認する。長時間の Retry-After や 429 の繰り返しでは台帳直下の network-paused.json を残し、その後も外部照会を止める。再開は指定の待機時間と配布元の状態を確認し、記録を台帳外へ退避した後に行う。未着と訂正の追加取得は監視を停止して [日次収集の手順](passages-update.md) で行う。

台帳の `day-ahead/YYYY-MM-DD/gold_forecast.json` に対象日、締切・発行時刻、入力 ID、各原本の取得時刻・ハッシュ、モデル版と全予測を保存する。ファイルのハッシュは破損検知用。同じディレクトリの `evaluations/<版ID>/` に下記を保存する。過去検証・当日版と区別し、実績日数は前日発行のある対象日だけを数える。

- `gold_forecast_evaluation.json` は地点・時台・モデル別に実測値、絶対誤差、先行時間（分）、品質、全モデルの共通評価可否を記録する。
- `gold_model_metrics.json` は日別のモデル別・地点別集計。24 時間、05〜23 時、それぞれの共通枠を分ける。matched_coverage は評価可能枠数を対象枠数で割った割合。WAPE は絶対誤差合計を実測合計で割った割合。実測合計ゼロでは null。
- `manifest.json` に評価した時刻とハッシュを保存する。観測や発行済み予測が同一なら再実行で評価版を増やさない。

## CPU Lambda の事前検証

実 AWS の作成は事前の費用承認後に限定する。以下はローカル検証。x86_64 の Docker、固定版モデル、最新の AWS Emulator を使う。Studio ではビルドとイメージ検証の際に `export BUILD_NETWORK=sagemaker` を設定する。Docker に渡すビルド入力は限定しており、台帳や実データはイメージに含めない。

```sh
make setup-emulator
make verify-emulator
tools/aws-emulator/.venv/bin/python tools/daily_lambda/check_emulator.py
bash tools/daily_lambda/build.sh
python3 tools/daily_lambda/app.py .artifacts/passages .artifacts/seed.zip
bash tools/daily_lambda/check_image.sh .artifacts/seed.zip
make verify
```

[コンテナ](../tools/daily_lambda/Dockerfile) の内部で Python と Node.js を併用し、モデルと設定のハッシュを検査する。[専用の Emulator 検証](../tools/daily_lambda/check_emulator.py) は一時的なループバック環境に合成ファイルを投入し、S3 の読み書き、非保存試験、同一状態での再実行、古い ETag での書き込み拒否を確認する。Emulator の標準テレメトリーをこの検証では無効化する。実際の IAM、コンテナ起動、Scheduler はこの検証の対象外。

## 東京への配備と停止

[CloudFormation テンプレート](../tools/daily_lambda/daily.yaml) は CPU 版 3,072 MB、タイムアウト 600 秒。EventBridge Scheduler は 01:10、03:10、08:10、21:10、22:10 JST。配備時は無効。Scheduler からの送信失敗は最大 1 回再試行、関数エラーの非同期再試行は 0 回。失敗時はキューに残り、SQS と CloudWatch Logs の保持は 7 日間。メール通知は設定しない。

1. 対象アカウントと東京の認証を確認する。同一アカウント・リージョンの非公開 ECR にイメージを push し、タグから取得したダイジェストを ImageUri として固定する。[Lambda の ECR 読み取り権限](https://docs.aws.amazon.com/lambda/latest/dg/images-create.html#images-create-permissions) を対象リポジトリで確認する。自動追加を使う場合、配備者には GetRepositoryPolicy と SetRepositoryPolicy も必要。
2. 下記の例は最終予測対象日を 1 月 9 日、最終照合日を 1 月 12 日に固定する。実行中のローカル監視を止め、最新の台帳で新規の seed.zip を作る。非公開・暗号化・版管理ありの S3 に初回だけ登録する。台帳を初期化し直さない。
3. 単発試験では実際の保存版と分離して推論し、外部取得・書き戻しを止める。戻り値の FunctionError がなく、forecast.available が正、errors が空、committed が false であることを確認する。定期実行の承認と確認に成功した場合に限り、同じパラメータで ScheduleState を ENABLED に更新する。

```sh
export AWS_REGION=ap-northeast-1
aws sts get-caller-identity
aws cloudformation validate-template --template-body file://tools/daily_lambda/daily.yaml
aws cloudformation deploy --stack-name toyama-daily --capabilities CAPABILITY_IAM \
  --template-file tools/daily_lambda/daily.yaml \
  --parameter-overrides ImageUri="${IMAGE_URI:?}" Through=2027-01-09 \
    ScheduleState=DISABLED ScheduleEnd=2027-01-12T14:59:59Z
bucket=$(aws cloudformation describe-stacks --stack-name toyama-daily \
  --query 'Stacks[0].Outputs[?OutputKey==`Bucket`].OutputValue | [0]' --output text)
aws s3api put-object --bucket "$bucket" --key forecast/state.zip --if-none-match '*' --body .artifacts/seed.zip
aws lambda invoke --function-name toyama-daily-forecast --cli-read-timeout 630 \
  --cli-binary-format raw-in-base64-out --payload '{"action":"smoke"}' .artifacts/invoke.json
```

S3 では試験期間に限り、原本・台帳と結果を `forecast/state.zip` の 1 オブジェクトで管理する。展開後 384 MiB、圧縮後 128 MiB が上限。[実行処理](../tools/daily_lambda/app.py) は変更のある回だけ元の ETag を条件に一括保存する。競合時は最新の版から再試行する。時間切れ前に保存できなかった場合は元の S3 版が残る。障害時にはスタックの出力にあるキュー、ログと S3 の版を確認し、欠落や破損があれば自動実行を止めて検証済みの版から復旧する。ローカルに戻す場合も S3 の最新版を新規ディレクトリに展開してから再開する。

早期停止には同じ CloudFormation 設定で ScheduleState を DISABLED に戻し、進行中の実行の完了を確認する。終了時刻を過ぎると新規の定期起動は止まる。スタック削除後も S3 と別途作成した ECR は残る。S3 の旧版は非現行になって 7 日で失効する。保存費用が続くため、必要な結果の退避と保管期間を確認して整理する。

2026 年 12 月 13 日に確認した[東京の Lambda 単価](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSLambda/current/ap-northeast-1/index.json) で、3 GB × 平均 60 秒 × 5 回 × 30 日は計算料が約 0.45 米ドル。全回 600 秒では約 4.50 米ドル。[東京の ECR](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonECR/current/ap-northeast-1/index.json) は標準保管で 1 GB 月あたり 0.10 米ドル。無料枠、再試行、手動実行、リクエスト料、S3、ログ、通信、税などを含まない概算であり、請求額の上限ではない。
