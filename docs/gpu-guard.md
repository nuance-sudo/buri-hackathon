# GPU 試験の自動撤収と通知

2026 年 12 月 14 日に GPU 試験を終了し、この監視スタックを削除した。以下は試験当時の手順。[現在の日次予測](forecast-flow.md) は CPU Lambda で稼働している。

[単発試験](gpu-lambda-trial.md)は通常、処理の終了時にスタックを削除する。実行元の停止や認証期限切れなどで削除処理が完了しない場合に備え、試験とは別の東京のスタック `toyama-gpu-guard` で監視する。監視に GPU は使わない。対象はこの手順で作成した試験だけで、他の EC2、既存の日次予測、アカウント全体の予算設定には触れない。

## いつ何が起きるか

| 条件 | 処理 |
| --- | --- |
| 作成前とイメージ転送後 | [試験スクリプト](../tools/gpu_lambda/trial.sh)が監視スタックと Lambda 応答の版（ともに 2）、2 分間隔のルールと宛先、監視 Lambda の状態を照合。管理対象の EC2 を検索できることも確認する。確認済みメール購読が 1 件以上あり、通知先を設定したアラーム 2 件がともに OK の場合だけ続行する。異常時は終了コード 5。 |
| 試験完了、失敗、割り込み | 実行元がすぐに撤収。失敗や撤収未完了のときは撤収を試みた後で SNS に試験名と結果を通知する。 |
| 関数の追加開始から 30 分以内に GPU を確保できない | 更新を取り消すか、完了していれば削除を要求する。30 分経過後に初めて確保した場合も撤収対象。 |
| GPU の起動から 10 分以上 15 分未満 | 2 分ごとの監視で未通知なら警告する。確保待ちの時間は含めない。 |
| GPU の起動から 15 分経過 | 更新中なら取り消し、ロールバック完了後にスタックを削除する。更新済みなら削除を要求する。撤収要求後に SNS に通知する。 |
| 関数の追加開始から 45 分経過 | GPU の情報にかかわらず撤収対象とする。実行元も更新要求、待機、推論と再試行で合計 45 分を上限とし、時間切れなら終了コード 124 で撤収処理に移る。 |
| 関数追加前に放置 | 転送中は GPU を使わないため、初回スタック作成から 60 分で撤収対象とする。 |
| 削除開始から 20 分経過、監視処理の失敗 | CloudWatch が監視 Lambda のエラーを検知して通知する。次回も状態を再確認する。 |
| 定期呼び出しが途絶えた場合 | EventBridge の配信成功回数を 5 分単位で 2 期間監視。欠測も異常扱いとし、手動の確認呼び出しは数えない。 |

### 時刻の取り方

確保待ちと全体の期限は、イメージ転送後に関数を追加する CloudFormation の更新開始時刻（`LastUpdatedTime`）から数える。GPU の警告・撤収は、[EC2 の管理対象を含む検索](https://docs.aws.amazon.com/cli/latest/reference/ec2/describe-instances.html)で取得した `LaunchTime` から数える。東京の同一アカウントで、試験専用の容量プロバイダー ARN が `aws:lambda:capacity-provider` タグと一致し、Lambda が管理する G6.xlarge に絞る。この更新開始以降の検索結果で最も早い起動時刻を、同じ試験に属する一時 ECR の `ToyamaGpuLaunch` タグに記録する。その後 GPU が置き換わってもこの時刻を使う。SNS への警告発行が成功した後は `ToyamaGpuWarned` を記録して次の巡回での再送を抑える。記録は一時 ECR の削除で消える。起動直後の準備時間も含むため、[EC2 の課金時間](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-lifecycle.html)と一致するとは限らない。

2026 年 12 月 13 日の試験では関数追加が 18 時 28 分 37 秒、GPU 起動が 18 時 35 分 15 秒、通常撤収開始が 18 時 41 分 01 秒だった。以前の監視では GPU 起動から約 5 分で警告が出ていた。新方式でこの時刻を再現すると通常撤収まで警告は出ない。

起動時刻の取得・保存で API エラーが起きた場合や、スタックと ECR の所有タグが一致しない場合は、関数の追加開始から 15 分を撤収の基準とし、監視エラーを記録する。検索が成功して該当インスタンスが 0 台なら確保待ちと判定する。試験開始前に EC2 の検索に失敗すると試験は開始できない。

いずれの期限も撤収を要求する目安。検知間隔、AWS の遅延、取消・削除の待ち時間が加わる。ローカルで時間切れとなっても、受け付け済みの推論や撤収の完了は別に確認する。料金の上限は保証しない。SNS 発行後の記録失敗や同時実行時には警告が重複する可能性がある。検知が 15 分以降になったときは予告を飛ばして撤収する。監視自体の停止時や権限の不備では手動復旧が必要になる。

[監視処理](../tools/gpu_lambda/guard.py)は名前が `toyama-gpu-` と小文字 16 進 12 桁、説明が試験テンプレートと一致し、`ToyamaGpuGuard=v1` と 32 桁の `TrialId` が付いた親なしのスタックを ID で操作する。外部の実行ロールを持つスタックは対象外。監視の版を 2 に上げても、所有権を確認するタグの値は引き続き v1 を使う。既存のタグなし試験へは遡及しない。作成から 30 分以上経過した ECR はスタックの DELETE_COMPLETE、所有タグの一致、同名の現役スタックがないことを確認してから削除する。EC2 の直接終了権限は付与しない。

## 検証と配備

リポジトリのルートで実施する。最初の 4 行はクラウド認証不要。Emulator はローカルのダミースタックと SNS → SQS 通知を確認し、実メールを送らない。

```sh
.venv/bin/python -m pytest -q tools/loop/tests/test_gpu*.py
tools/aws-emulator/.venv/bin/python tools/aws-emulator/gpu_guard_smoke.py
mkdir -p .artifacts/gpu/guard
python3 tools/gpu_lambda/guard_template.py > .artifacts/gpu/guard/template.yaml
aws --region ap-northeast-1 cloudformation validate-template --template-body file://.artifacts/gpu/guard/template.yaml
```

[テンプレート原本](../tools/gpu_lambda/guard.yaml)に Python コードを埋め込んだ生成物を使う。監視は常設で、Lambda、CloudWatch の標準アラーム 2 件、7 日間のログ、SNS 等に利用料が生じうる。2026 年 12 月 13 日に東京の AWS Price List で確認した標準アラーム単価は 1 指標あたり月 0.10 USD。今回の 2 指標は無料枠適用前で月 0.20 USD（[CloudWatch 料金](https://aws.amazon.com/cloudwatch/pricing/)）。監視と通知先の承認後、専用の AWS 認証を選び、`EXPECTED_ACCOUNT` に確認済みのアカウント番号、`GPU_ALERT_EMAIL` に承認した宛先を設定する。メールはリポジトリやスタックのパラメーターに保存しない。初回のみ以下を実行する。

```sh
(
  set -eu
  export AWS_DEFAULT_REGION=ap-northeast-1
  test "$(aws --region ap-northeast-1 sts get-caller-identity --query Account --output text)" = "${EXPECTED_ACCOUNT:?}"
  : "${GPU_ALERT_EMAIL:?}"
  aws --region ap-northeast-1 cloudformation create-stack --stack-name toyama-gpu-guard \
    --capabilities CAPABILITY_IAM --template-body file://.artifacts/gpu/guard/template.yaml
  aws --region ap-northeast-1 cloudformation wait stack-create-complete --stack-name toyama-gpu-guard
  aws --region ap-northeast-1 sns subscribe --topic-arn "arn:aws:sns:ap-northeast-1:${EXPECTED_ACCOUNT}:toyama-gpu-guard" \
    --protocol email --notification-endpoint "$GPU_ALERT_EMAIL"
)
```

宛先の所有者が SNS の確認メールで購読を確定する。配備直後のアラームが OK になるまで待ち、次の確認で `ready` が true になることを確かめる。これは試験を起動しない。既存の監視を更新する場合は、実行中の試験がないときに同名のスタックを更新し、再確認する。購読の再作成は不要。監視と試験スクリプトは同じ版を使う。旧版のままでは起動前の版の確認で停止する。

```sh
aws --region ap-northeast-1 lambda invoke --function-name toyama-gpu-guard \
  --cli-binary-format raw-in-base64-out --payload '{"action":"check"}' .artifacts/gpu/guard/check.json
cat .artifacts/gpu/guard/check.json
```

## アラート対応

1. 通知の名前と東京の CloudFormation イベントを照合する。監視障害時は `/aws/lambda/toyama-gpu-guard` のログ、ルール、権限、SNS 購読を確認する。復旧までは新しい試験を始めない。
2. [停止と復旧](gpu-lambda-trial.md#停止と復旧)に従って所有タグを確認し、必要なら手動で撤収する。EC2 は管理対象を含めて確認する。

```sh
aws --region ap-northeast-1 ec2 describe-instances --include-managed-resources \
  --filters Name=instance-type,Values=g6.xlarge \
  --query 'Reservations[].Instances[].[State.Name,LaunchTime,Operator.Principal]'
```

3. 試験用スタックと ECR の削除、GPU の終了を確認する。監視を廃止するときは全試験の撤収後に監視用スタックを削除する。監視がなくなると次回の試験は開始できなくなる。
