# AWS Emulator の導入と互換性スパイク

対象は [Issue #2](https://github.com/nuance-sudo/buri-hackathon/issues/2) の S3、Lambda、API Gateway、CDK です。現行の Stage 2 は #9 の TypeScript CDK 分析 API スタックを配備します。 [CDK アプリ](../infra/cdk) · [API 契約](api-contract.md) · [ADR 0004](adr/0004-analytics-api-and-s3-snapshot.md)

## バージョンと導入

Stage 2 には公式 Skill の手順に従い、`LTS/latest` の AWS Emulator を使います。下のスパイク記録は **1.0.1046** で取得した結果です。`make verify-emulator` は実行したバージョンを `version.log` に記録します。CDK と Boto3 の依存関係はリポジトリ内のロックファイルで固定しています。 [AWS Emulator のリリース](https://github.com/aws/aws-emulator/releases)

Stage 2 は Linux のネイティブ実行を前提とします。公式配布先にアクセスできるホストで、OS と CPU に対応するパッケージを選びます。Debian / Ubuntu で `sudo` を使わず準備する場合は、一時領域に公式パッケージと署名を取得します。 [Linux での導入](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-linux.html)

```sh
emulator_dir=$(mktemp -d)
package="aws-emulator_$(dpkg --print-architecture).deb"
release=https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS/latest
curl -fsSLo "$emulator_dir/$package" "$release/$package"
curl -fsSLo "$emulator_dir/$package.sig" "$release/$package.sig"
```

公式手順に従い、公開鍵の指紋とパッケージの署名を確認してから展開します。 [パッケージの署名検証](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-linux.html#getting-started-linux-verify)

```sh
dpkg-deb -x "$emulator_dir/$package" "$emulator_dir/extracted"
export AWS_EMULATOR_BIN="$emulator_dir/extracted/opt/aws-emulator/bin/aws-emulator"
"$AWS_EMULATOR_BIN" --version
```

パッケージをインストール済みの場合は PATH 上の `aws-emulator` を使えます。 [AWS Emulator コマンドリファレンス](https://docs.aws.amazon.com/emulator/latest/userguide/cli-reference.html)

公式の `aws-emulator` Skill は AWS の公開リポジトリから参照できます。このスパイクでは取得時のコミット `8bc635d` の Skill と手順を確認しました。対応するエージェントへのインストールには、AWS CLI 2.35.0 以上で `aws agent-toolkit add-skill --skill-name aws-emulator --region us-east-1` を使えます。 [確認した公式 Skill](https://github.com/aws/agent-toolkit-for-aws/tree/8bc635d491131d2c7cb046c6da49b56dfd38ff1a/plugins/aws-core/skills/aws-emulator) · [AWS のインストール手順](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-agent.html)

## 認証・TLS と検証コマンド

リポジトリのルートで実行します。初回の依存取得にはネットワークと Python 3.12（venv と pip を含む）、Node.js 20.19.6 または 24、npm、GNU Make が必要です。

```sh
make setup-emulator
make verify-emulator
make logs-emulator
```

各実行は新しい一時領域と空きループバックポートで Emulator を起動します。起動時に認証を有効にし、テレメトリを無効にします。その回の `ca.pem` で HTTPS の `/__admin/health` を確認した後、合成 fixture から配信用 JSON の v1・v2 と Node.js Lambda ZIP を生成し、`npm_config_offline=true` で CDK synth を実行します。CloudFormation は `BootstraplessSynthesizer` と S3 上の ZIP を使って `ToyamaPulseApiStack` を配備します。HTTP API で未投入 503、v1 の正常・異常応答、Lambda 再配備なしの v2 への切替を確認します。 [CDK と AWS Emulator の公式手順](https://docs.aws.amazon.com/cdk/v2/guide/testing-locally-aws-emulator.html)

子プロセスには親の `AWS_*` を引き継がず、npm の更新確認と CDK の外部参照・テレメトリを無効にします。各 AWS チェックで専用の署名キーを使い、STS が `000000000000` を返すことを確認します。SDK は検証用 CA を使い、`https://127.0.0.1:<port>` 以外へのリクエストを拒否します。API Gateway の呼び出しは同じ Emulator の署名済み `GetApi` が返す専用 HTTPS ポートを使い、接続先を `127.0.0.1` に限定して同じ CA で検証します。 [公式 SDK 接続手順](https://docs.aws.amazon.com/emulator/latest/userguide/point-sdk-to-emulator.html)

成功・失敗・割り込み時にその回の Emulator を停止し、設定、署名キー、証明書、CDK 出力を含む一時領域を削除します。実行ごとの終了コードとログは `.artifacts/emulator/<実行ID>/` に残ります。Stage 1 と実環境の Stage 3 を含む開発手順はハーネスの文書を参照してください。 [検証フロー](loop-harness.md)

## 確認結果

以下は #2 の Python スパイク当時の記録です。

Stage 2 の Make ターゲットでも、公式 Debian パッケージ 1.0.1046 で HTTPS ヘルスチェックから HTTP API まで通し、全ステップが終了コード 0 で完了しました。通信追跡ではループバックの IP アドレスだけを観測し、synth の失敗時と `SIGTERM` での中断時にはプロセスと一時領域が残らないことを確認しました。

2026-12-05 に AWS 公式 Debian パッケージ 1.0.1046 の署名と公開鍵の指紋を確認し、一時領域に展開して Linux で起動しました。専用 CA を指定したループバックの HTTPS ヘルスチェックは `ok` を返しました。終了時には実行用の CA と認証ファイルが削除されました。 [実行結果の記録](https://github.com/nuance-sudo/buri-hackathon/pull/17)

| 操作 | Codex 環境での実測 | AWS 公開レポート 1.0.1046 の対応するテスト |
| --- | --- | --- |
| S3 PutObject / GetObject | `smoke.py s3` が終了コード 0 | `s3.cli-s3-put-get-roundtrip` が成功 |
| Python 3.12 Lambda の Invoke | `smoke.py lambda` が終了コード 0 | `lambda.invoke-echo` が成功 |
| HTTP API の GET → Lambda プロキシ | `smoke.py gateway` が終了コード 0 | `apigatewayv2.invoke-http-api-lambda-proxy` が成功。HTTP 200 とリクエストを反映した応答を検査 |
| CDK synth | `npm run synth` が終了コード 0 | 参考として `cloudformation__dynamodb__ecr__iam__s3__ssm.cdk-bootstrap-provisions-toolkit-and-serves-default-synth-deploy` が成功 |
| 生成テンプレートのローカル配備 | `smoke.py deploy` が終了コード 0 | 上記 CDK テストはデフォルトの bootstrap を利用した別構成 |

専用認証ファイルがない場合は終了コード 1 で停止しました。模擬のローカル TLS エンドポイントでは、親プロセスの AWS 設定の無視、認証ファイルの形式不正、アカウントの不一致、SDK と API Gateway のループバック外の宛先拒否を確認しました。

公開スコアの SHA-256 を GitHub Release の値と照合し、Evaluation Suite の対応するテストを確認しました。公開レポートには `lambda.invoke-with-response-stream-managed-streaming`、`cloudformation.cdk-rebootstrap-with-a-custom-template-updates-the-toolkit-stack-in-place` の失敗もあります。これらは今回の最小スコープの対象外です。このプロジェクトの操作で `NotImplemented` が出た場合は、操作名、HTTP ステータス、Emulator バージョンを記録します。 [公開レポート](https://github.com/aws/aws-emulator/releases/tag/v1.0.1046) · [Evaluation Suite](https://github.com/aws/aws-emulator-evaluation-suite/tree/5861b9208a1a9c5665cd634c68f00fb562bc7088)

初回の検証は公式配布先へのアクセス制限で止まり、構文チェック、Lambda ハンドラーの直接実行、SDK・HTTP のスタブまで確認しました。固定版の公式パッケージを取得できた環境で通し検証を行った結果が上の表です。SAM CLI への切り替えは互換性不足が生じた場合に検証します。

Codex の公式 `aws-emulator` Skill は `aws agent-toolkit list-installed-skills --agent codex` で配置を確認しました。公式カタログの v2 から取得した `SKILL.md` と参照文書8件はすべて配置済みファイルとバイト単位で一致しました。Skill に沿った検証では、ループバックの HTTPS ヘルスチェック、STS アカウント `000000000000`、SQS の `hello` 送受信、正常停止を確認しました。 [追加検証](https://github.com/nuance-sudo/buri-hackathon/issues/2) · [AWS CLI の公式手順](https://docs.aws.amazon.com/agent-toolkit/latest/userguide/aws-cli.html)

## AWS 移行に向けた公開結果の確認

2026-12-11 に [公式 v1.0.1202 の scores.json.gz](https://github.com/aws/aws-emulator/releases/tag/v1.0.1202) と [評価テストのソース](https://github.com/aws/aws-emulator-evaluation-suite/tree/763441bbc99aa71cae2f9ba723db580d59a95fde) を照合しました。以下は公開された個別テストの結果です。手元の 1.0.1046 は更新していません。現行の `make verify-emulator` の検証範囲は前節に記載しています。

| 操作 | 公開テストと結果 |
| --- | --- |
| Athena で CSV 外部表を GROUP BY 集計 | `athena/group-by-aggregation-matches-independently-computed-values` passed |
| Glue でテキスト外部表を作成し列定義を取得 | `glue/glue-tsd-external-table-schema-round-trips-with-catalog-defaults` passed |
| Node.js 24 の Web Function に署名付き GET | `lambda-web/signed-https-get-on-web-function-endpoint-serves-handler-response` passed |
| 固定リビジョンに追加エンドポイントを設定 | `lambda-web/endpoint-auth-type-enforces-sigv4-for-iamauth-and-allows-unsigned-for-applicationmanaged` passed |

評価対象は `e2c16e92aab8d6afd0e82811a45a74b7ace9db0d`、評価日時は 2026-12-11 18:08 UTC、圧縮レポートの SHA-256 は `ebe5fcc8c66e139e5dd12a1c7725b99995652912b1df92b2fe165237927876b6` です。

[#48](https://github.com/nuance-sudo/buri-hackathon/issues/48) では実際のアプリと合成 fixture で、上記の操作と Parquet、JST・欠測を含む SQL の挙動を確認します。IAM 権限の有効性、実際の PR URL、費用は [#14](https://github.com/nuance-sudo/buri-hackathon/issues/14) の実環境で確認します。S3 Tables や Amplify Gen 3 の互換性は未検証です。

## 互換性が不足した場合の開発経路

Lambda の実行または HTTP API の接続に互換性の問題が出た場合は、代替の AWS SAM CLI を検証します。必要に応じて SAM 用のテンプレートを用意し、`sam local invoke` と `sam local start-api` で確認します。この CDK テンプレートをそのまま SAM で実行できるとは確認していません。CloudFormation 固有の問題が発生した場合は、CDK synth を構成の検査に使い、ローカルで対応するリソースの準備を SDK に切り替えます。S3 または Emulator を起動できない環境では、ファイル上の合成 fixture を読むアダプターで #3・#9 の通常の検証を進めます。いずれの場合も、実環境との互換性は #14 の統合検証で確認します。 [SAM のローカル実行](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/using-sam-cli-local.html) · [ハーネス #3](https://github.com/nuance-sudo/buri-hackathon/issues/3) · [垂直スライス #9](https://github.com/nuance-sudo/buri-hackathon/issues/9) · [統合検証 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14)
