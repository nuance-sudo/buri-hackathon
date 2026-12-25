# 東京の専用 Web Function で合成質問を測る

ローカルでの確認後、実 AWS の利用範囲・費用上限とリクエスト数の承認を得てから実行する。公開スタックに変更は加えない。テンプレートは Web Function、固定リビジョン、IAM 認証エンドポイント、実行ロールとロググループをまとめて作る。実行環境ごとに同時 1 件、最大 2 環境。HTTP タイムアウトは 90 秒。これらは料金の上限を保証しない。

## オフラインで確認する

リポジトリのルートで Python 3.12、Node.js 24 を使用する。署名テストには模擬資格情報と模擬 HTTPS 接続を使う。

```bash
python3 -m venv .artifacts/lfm-aws
py=.artifacts/lfm-aws/bin/python
"$py" -m pip install --require-hashes -r tools/aws-emulator/requirements.txt
"$py" -m unittest discover -s tools/lfm
# cfn-lint を別環境に導入した場合
cfn-lint -r ap-northeast-1 --template tools/lfm/web-function.yaml
```

## 1 モデルにつき 1 スタックを新規作成する

専用プロファイル `CONVERSATION_PROFILE`、東京の非公開・バージョニング有効な検証用バケット `CODE_BUCKET`、検証用 ZIP のパス `ZIP` を指定する。AWS CLI v2 を使う。次の手順は同じ Bash セッションで実行し、作成したスタック ID とオブジェクトの版を撤収まで控える。

```bash
set -euo pipefail
aws_lfm() { aws --profile "${CONVERSATION_PROFILE:?}" --region ap-northeast-1 "$@"; }
account=$(aws_lfm sts get-caller-identity --query Account --output text)
stack=kanburi-lfm-$(openssl rand -hex 6)
key="$stack/model.zip"
echo "arn:aws:lambda:ap-northeast-1:$account:web-function/$stack/revision/*"
echo "arn:aws:s3:::${CODE_BUCKET:?}/$key"
```

バケット側で[公式の読み取り権限](https://docs.aws.amazon.com/lambda/latest/dg/web-functions-code-s3.html)を確認する。上のリビジョン ARN を `aws:SourceArn` 条件に指定し、対象キーの `s3:GetObject` と `s3:GetObjectVersion` を `lambda.amazonaws.com` に許可する。配備者にも読み取り権限が必要。テンプレートは既存のバケットポリシーに触れない。

```bash
version=$(aws_lfm s3api put-object --bucket "$CODE_BUCKET" --key "$key" --body "${ZIP:?}" \
  --expected-bucket-owner "$account" --query VersionId --output text)
[[ -n $version && $version != None && $version != null ]]
echo "$key $version"
stack_id=$(aws_lfm cloudformation create-stack --stack-name "$stack" --capabilities CAPABILITY_IAM \
  --template-body file://tools/lfm/web-function.yaml --query StackId --output text --parameters \
  "ParameterKey=CodeBucket,ParameterValue=$CODE_BUCKET" "ParameterKey=CodeKey,ParameterValue=$key" \
  "ParameterKey=CodeVersion,ParameterValue=$version")
echo "$stack_id"
aws_lfm cloudformation wait stack-create-complete --stack-name "$stack_id"
lfm_output() {
  aws_lfm cloudformation describe-stacks --stack-name "$stack_id" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text
}
LFM_ENDPOINT_ARN=$(lfm_output EndpointArn)
LFM_REVISION=$(lfm_output RevisionId)
export LFM_ENDPOINT_ARN LFM_REVISION CONVERSATION_PROFILE
```

## 署名して送信する

呼び出し側には、同じアカウントの `LFM_ENDPOINT_ARN` に対する `lambda:GetWebFunctionEndpoint` と `lambda:InvokeWebFunctionEndpoint` が必要。[SigV4](https://docs.aws.amazon.com/lambda/latest/dg/web-functions-endpoint-access-control.html) のサービス名は `lambda`。スクリプトがリビジョンと IAM 認証を照合し、東京のドメインの `/choose` に本文の SHA-256 を付けて 1 件ずつ送る。認証情報は保存しない。

`LFM_MAX_REQUESTS` に 1 回の実行で承認済みの件数を指定する。入力は同じコミットから生成した合成データ全件のみ。逆順試験は別ファイルに出力し、`requests` と `invoke.py` の双方に `--reverse` を追加する。採点は `score 通常.jsonl 逆順.jsonl` の順。途中失敗で再試行せず停止する。部分結果は採点せず、撤収する。経過時間は HTTPS 接続を含む。採点には [Stickler](../../docs/stickler.md) を準備する。

```bash
export STICKLER_PYTHON="$PWD/.artifacts/stickler-venv/bin/python"
export LFM_MAX_REQUESTS="${LFM_MAX_REQUESTS:?}"
out=".artifacts/$stack.jsonl"
node tools/lfm/bench.mjs requests | "$py" tools/lfm/invoke.py > "$out"
node tools/lfm/bench.mjs score "$out"
```

## 撤収する

エラー時も、今回のスタック ID と検証用 ZIP の版を確認してから削除する。スタックの削除後に今回の読み取り許可だけをバケットから外す。

```bash
aws_lfm cloudformation delete-stack --stack-name "${stack_id:?}"
aws_lfm cloudformation wait stack-delete-complete --stack-name "$stack_id"
aws_lfm s3api delete-object --bucket "${CODE_BUCKET:?}" --expected-bucket-owner "${account:?}" \
  --key "${key:?}" --version-id "${version:?}"
```
