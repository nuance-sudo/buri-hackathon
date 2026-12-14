# PULSE・TRAM チーム限定プレビュー

[実環境統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14) のうち、東京の独立した `ToyamaPulsePreview` で合成 fixture のみを確認する。日次予測、実測、GitHub 連携、自動 PR 配備、本番の公開は対象に含めない。API の比較と PR ごとの分離は [#46](https://github.com/nuance-sudo/buri-hackathon/issues/46)・[#47](https://github.com/nuance-sudo/buri-hackathon/issues/47) で続ける。

## 費用と運用判断

2026-12-14 時点の 30 日分の目安。チームで月 200 回のページ表示、API 1 万回、静的ファイルと API の転送合計 1 GB 以内、ログ 100 MB 以内を想定。無料枠やクレジットは差し引かない。

| 項目 | 米ドル/月 | 計算・配分 |
| --- | ---: | --- |
| 既存予測 | 1.27 | [CPU Lambda](forecast-daily.md#東京への配備と停止) が平均 60 秒で 1 日 6 回、ECR は約 7.4 GB |
| プレビュー | 1.00 | [Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/) 1 件に 0.40、[HTTP API](https://aws.amazon.com/api-gateway/pricing/) と [Lambda](https://aws.amazon.com/lambda/pricing/)（512 MB × 平均 0.5 秒 × 1 万回）に 0.10、[Amplify](https://aws.amazon.com/amplify/pricing/) の ZIP 配信・通信に 0.50 を配分 |
| 共通 | 1.20 | 既存の予測台帳とプレビューの [S3](https://aws.amazon.com/s3/pricing/)、ログ、定期実行、既存の分類用シークレットなどの予備費 |
| 告知分類・予備 | 1.50 | 外部 API 等の変動費に割り当てる。プレビューからの呼び出しはない |

計 4.97 米ドル。仮に 1 ドル 165 円、税込み換算の余裕を 10% として約 902 円。開発環境の費用は別。CDK から Gen 3 Basic の適用を確認できないため、[東京の Amplify 従量料金](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSAmplify/current/ap-northeast-1/index.json)で 1 GB の配信を 0.15 米ドル、保管を 1 GB 月 0.023 米ドルと見込み、ローカルでビルドする。実行時間や転送量によって変わり、月 1,000 円を保証しない。AWS Budgets の既存通知はアカウント全体用で、この展示の予算超過を検知できない。利用中は API Gateway の Count・5xx、Lambda の Duration、CloudWatch Logs の IncomingBytes と請求明細、外部 API の利用額を確認し、超過見込み時はプレビューを停止する。

## 配備前の確認

配備先の AWS アカウントと追加費用の承認、東京の CDK bootstrap を確認する。既存の予測用リソースに権限を追加しない。AWS のプロファイルや接続先を Emulator と共用しない。

```sh
make setup
make setup-emulator
make verify
make verify-emulator
npm run build:lambda
npm --prefix infra/cdk run build
node --test infra/cdk/dist/preview.test.js
npm --prefix infra/cdk run synth -- -c deployMode=preview
aws sts get-caller-identity --region ap-northeast-1
(cd infra/cdk && AWS_REGION=ap-northeast-1 ./node_modules/.bin/cdk deploy -c deployMode=preview ToyamaPulsePreview)
```

[CDK](../infra/cdk/preview.ts) が Amplify に手動配備用の preview ブランチを作る。ブラウザのユーザー名は `team`。パスワードと画面内のアクセスコードにはスタック出力 `TeamSecret` が指す Secrets Manager の同じ値を使う。値は権限のあるメンバーだけが取得し、Git、ログ、URL、ビルド変数には含めない。Amplify 設定の読み取り権限も管理者に限定し、設定全体をログに出さない。共有コードなので個人ごとの失効はできない。自動ローテーションは設定しない。変更時は Amplify 側にも新しい値を反映し、旧コードの拒否を確認する。Lambda のキャッシュは最長 60 秒。 [アクセスコードの入力画面](images/aws-preview-access.png)

API Gateway は GET 12 経路だけを用意し、許可した画面の Origin に対して CORS に応答する。認証は Lambda が全経路で行う。拒否した呼び出しも課金対象になり得る。ステージで秒間 15・バースト 40 を目安に制限する。Lambda は専用バケットを一覧でき、オブジェクトは `snapshots/synthetic-v1/` のみ読める。ログ保持は 7 日。実データは投入しない。

## 初回データと画面の反映

CDK で作ったリソースに、合成データとビルド成果物を別々に投入する。CloudFormation の出力で対象を確認する。以下は初回用で、固定版の登録済みオブジェクトを上書きしない。

```bash
set -eu
export AWS_REGION=ap-northeast-1
preview_output() {
  aws cloudformation describe-stacks --stack-name ToyamaPulsePreview \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text
}
bucket=$(preview_output SnapshotBucketName)
api=$(preview_output ApiEndpoint)
test "$(preview_output SnapshotVersion)" = synthetic-v1
test "$api" = "https://$(preview_output ApiId).execute-api.ap-northeast-1.amazonaws.com"
mkdir -p .artifacts
work=$(mktemp -d "$PWD/.artifacts/preview.XXXXXXXX")
npm run fixture:build -- --output "$work/fixture"
npm run snapshot:export -- --source "$work/fixture" --output "$work/export" \
  --version synthetic-v1 --published-at-jst 2026-05-06T09:00:00+09:00 \
  --extensions data/fixtures/synthetic/lakehouse-extensions
prefix=snapshots/synthetic-v1
upload_preview_file() {
  aws s3api put-object --bucket "$bucket" --key "$1" --body "$work/export/$1" \
    --if-none-match '*' --content-type application/json >/dev/null
  aws s3api get-object --bucket "$bucket" --key "$1" "$work/check" >/dev/null
  cmp "$work/export/$1" "$work/check"
}
for file in "$work/export/$prefix"/tables/*.json "$work/export/$prefix"/{parking-reference,tram-network}.json; do
  upload_preview_file "${file#"$work/export/"}"
done
upload_preview_file "$prefix/delivery-manifest.json"
VITE_TEAM_PREVIEW=true VITE_API_ORIGIN="$api" npm --prefix apps/web run build -- --outDir "$work/web"
(cd "$work/web" && python3 -m zipfile -c "$work/web.zip" index.html assets)
```

Amplify コンソールで出力 `WebAppId` のアプリを選び、パスワード保護が有効であることを確認した上で `preview` に `web.zip` を[手動配備](https://docs.aws.amazon.com/amplify/hosting/userguide/manual-deploys.html)する。更新時は画面のビルドと ZIP 配備だけを繰り返せる。切り戻しは確認済みの旧 ZIP を同じブランチに再配備する。今回の配備では同じ手動配備 API を SDK から使用した。API の版は固定しており `current.json` を投入しない。

## 実環境での確認

2026-12-14 に東京で CDK を配備した。ブラウザ認証なしで画面は 401。API は許可以外の Origin で 403、許可 Origin でも認証なし・不正コードで 401、正しい認証で投入前 503。合成データ 18 ファイルの読み戻し照合後、12 経路で 200 と `x-snapshot-version: synthetic-v1`、不正なクエリで 400 を確認した。Chromium で認証、3 地点の表示、5 月 4 日の 10 時台から 11 時台への変更、電停の予定 2 本/時、再読込時の再認証を確認した。

![プレビューで合成データを使い、11 時台の人流と電車を比較](images/aws-preview-pulse-tram.png)

## 停止・撤収

緊急時は対象スタックの `ApiFunctionName` の予約済み同時実行数を 0 にし、Amplify の preview ブランチを停止・削除する。通常の撤収では先に `SnapshotBucketName` を控え、対象を再確認して CDK の `destroy -c deployMode=preview ToyamaPulsePreview` を行う。スタックのシークレットとログも削除される。保持された専用 S3 バケットは合成データだけであることを確認後、旧版と削除マーカーを含めて空にし、削除する。URL と API の停止を確認する。共有の CDKToolkit、日次予測用スタック・台帳は撤収対象に含めない。通信断時は[ローカルの検証手順](loop-harness.md)を利用する。
