# AWS Emulator の導入と互換性スパイク

対象は [Issue #2](https://github.com/nuance-sudo/buri-hackathon/issues/2) の S3、Lambda、API Gateway、CDK です。検証用の最小スタックは [tools/aws-emulator](../tools/aws-emulator) にあります。

## バージョンと起動

互換性比較の基準は AWS Emulator **1.0.1046**（2026-12-05 JST 時点の公開最新版）です。配布先の `LTS/latest` は更新されるため、検証の開始前に `aws-emulator --version` で実行するバージョンを照合します。最新版が変わった場合は、対応する公開レポートと同じバージョンで再検証し、結果を別に記録します。CDK と Boto3 の依存関係はリポジトリ内のロックファイルで固定しています。 [AWS Emulator 1.0.1046](https://github.com/aws/aws-emulator/releases/tag/v1.0.1046)

Lambda 実行の検証には Python 3.12 を使います。Linux では AWS の公式パッケージをインストールします。macOS・Windows では公式 Docker 手順を参照し、API Gateway のデータプレーン用に別途割り当てられるループバックポートに注意してください。このスパイクの通し検証は Linux のネイティブ実行を前提としています。 [Linux での導入](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-linux.html) · [Docker での導入](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-docker.html)

```sh
aws-emulator --version | grep -E '(^|[[:space:]])1[.]0[.]1046($|[[:space:]])' &&
  aws-emulator --bind 127.0.0.1 --port 9297 --auth on --telemetry off
```

Emulator はフォアグラウンドで実行します。検証後は起動した端末で Ctrl+C を押して終了します。リソースはメモリに保持されるため、再起動すると検証用スタックとデータが消えます。再検証は新しいプロセスで行います。 [AWS Emulator コマンドリファレンス](https://docs.aws.amazon.com/emulator/latest/userguide/cli-reference.html)

公式の `aws-emulator` Skill は AWS の公開リポジトリから参照できます。このスパイクでは取得時のコミット `8bc635d` の Skill と手順を確認しました。対応するエージェントへのインストールには、AWS CLI 2.35.0 以上で `aws agent-toolkit add-skill --skill-name aws-emulator --region us-east-1` を使えます。 [確認した公式 Skill](https://github.com/aws/agent-toolkit-for-aws/tree/8bc635d491131d2c7cb046c6da49b56dfd38ff1a/plugins/aws-core/skills/aws-emulator) · [AWS のインストール手順](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-agent.html)

## 認証・TLS と検証コマンド

Emulator が起動ごとに生成する専用の署名キーと `ca.pem` を使います。検証スクリプトは親プロセスの AWS 設定を破棄し、SDK の宛先を `https://127.0.0.1:<port>` に固定します。設定が不足している場合、STS が検証用アカウント `000000000000` を返さない場合、リクエスト先が許可したループバックから外れる場合は処理を中断します。API Gateway の呼び出しも、返されたループバックアドレスに直接接続し、HTTPS には検証用 CA を使います。署名キー、設定ファイル、証明書は各実行に閉じ、リポジトリには含めません。 [公式 SDK 接続手順](https://docs.aws.amazon.com/emulator/latest/userguide/point-sdk-to-emulator.html)

リポジトリのルートから以下を実行します。依存関係には Node.js、npm、Python 3.12、uv が必要です。

```sh
cd tools/aws-emulator
npm ci
uv venv --python 3.12 .venv
uv pip sync --python .venv/bin/python --require-hashes requirements.txt
npm run synth

curl --noproxy 127.0.0.1 --fail --silent --show-error \
  --cacert ~/.aws/emulator/9297/ca.pem https://127.0.0.1:9297/__admin/health
.venv/bin/python smoke.py deploy
.venv/bin/python smoke.py s3
.venv/bin/python smoke.py lambda
.venv/bin/python smoke.py gateway
```

ポートを変更した場合は `smoke.py` に `--port` を渡します。生成ファイルの場所を明示する場合は `--run-dir` を使います。起動前でも synth は実行できます。CloudFormation への送信は `deploy` が担当し、インラインの Lambda と `BootstraplessSynthesizer` を使うこのスタックは CDK bootstrap を省略します。各チェックはデプロイ済みスタックの出力を使い、成功時に `PASS <check>` を表示します。失敗時は終了コードとエラーが出ます。 [CDK と AWS Emulator の公式手順](https://docs.aws.amazon.com/cdk/v2/guide/testing-locally-aws-emulator.html)

## 確認結果

| 操作 | この Cloud での結果 | AWS 公開レポート 1.0.1046 の対応するテスト |
| --- | --- | --- |
| S3 PutObject / GetObject | 実行待ち | `s3.cli-s3-put-get-roundtrip` が成功 |
| Python 3.12 Lambda の Invoke | ローカルの Python でハンドラーの戻り値を確認。Emulator での実行待ち | `lambda.invoke-echo` が成功 |
| HTTP API の GET → Lambda プロキシ | 実行待ち | `apigatewayv2.invoke-http-api-lambda-proxy` が成功。HTTP 200 とリクエストを反映した応答を検査 |
| CDK synth | 成功。S3、Lambda、HTTP API、ルート、統合、Lambda 呼び出し許可の定義を確認 | 参考として `cloudformation__dynamodb__ecr__iam__s3__ssm.cdk-bootstrap-provisions-toolkit-and-serves-default-synth-deploy` が成功 |
| 生成テンプレートのローカル配備 | 実行待ち | 上記 CDK テストはデフォルトの bootstrap を利用した別構成。このスタックの配備は実機で確認する |

接続ガードは模擬のローカル TLS エンドポイントで検証しました。親プロセスの AWS 設定の無視、認証ファイルの不足・形式不正、アカウントの不一致、SDK と API Gateway のループバック外の宛先拒否を確認しました。

公開スコアの SHA-256 を GitHub Release の値と照合し、Evaluation Suite の対応するテストを確認しました。公開レポートには `lambda.invoke-with-response-stream-managed-streaming`、`cloudformation.cdk-rebootstrap-with-a-custom-template-updates-the-toolkit-stack-in-place` の失敗もあります。これらは今回の最小スコープの対象外です。このプロジェクトの操作で `NotImplemented` が出た場合は、操作名、HTTP ステータス、Emulator バージョンを記録します。 [公開レポート](https://github.com/aws/aws-emulator/releases/tag/v1.0.1046) · [Evaluation Suite](https://github.com/aws/aws-emulator-evaluation-suite/tree/5861b9208a1a9c5665cd634c68f00fb562bc7088)

Cloud 環境から公式配布先 `downloads.aws.com` へのアクセスは HTTP 403 で拒否され、ドメイン追加も公開済み環境設定で拒否されました。公式ソースビルドの必要空き容量は100 GB以上で、この環境の空き容量は7.5 GBでした。S3、Lambda、API Gateway、CloudFormation の通し検証には、公式パッケージを取得できる Linux 環境で上のコマンドを実行します。 [公式ソースビルド要件](https://github.com/aws/aws-emulator/tree/v1.0.1046#building-from-source)

## 互換性が不足した場合の開発経路

Lambda の実行または HTTP API の接続に互換性の問題が出た場合は、AWS SAM CLI の `sam local invoke` と `sam local start-api` を使います。CloudFormation 固有の問題が発生した場合は、CDK synth を構成の検査に使い、ローカルで対応するリソースの準備を SDK に切り替えます。S3 または Emulator を起動できない環境では、ファイル上の合成 fixture を読むアダプターで #3・#9 の通常の検証を進めます。いずれの場合も、実環境との互換性は #14 の統合検証で確認します。 [SAM のローカル実行](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/using-sam-cli-local.html) · [ハーネス #3](https://github.com/nuance-sudo/buri-hackathon/issues/3) · [垂直スライス #9](https://github.com/nuance-sudo/buri-hackathon/issues/9) · [統合検証 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14)
