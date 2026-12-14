# PULSE・TRAM チーム限定プレビュー

[実環境統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14) のうち、東京の独立した `ToyamaPulsePreview` で合成 fixture のみを確認する。日次予測、実測、GitHub 連携、自動 PR 配備、本番の公開は対象に含めない。API の比較と PR ごとの分離は [#46](https://github.com/nuance-sudo/buri-hackathon/issues/46)・[#47](https://github.com/nuance-sudo/buri-hackathon/issues/47) で続ける。

## 費用と運用判断

2026-12-14 時点の 30 日分の目安。チームで月 200 回のページ表示、API 1 万回、静的ファイルと API の転送合計 1 GB 以内、ログ 100 MB 以内を想定。Cognito はアカウントの無料枠が使える場合を想定し、その他の無料枠やクレジットは差し引かない。

| 項目 | 米ドル/月 | 計算・配分 |
| --- | ---: | --- |
| 既存予測 | 1.27 | [CPU Lambda](forecast-daily.md#東京への配備と停止) が平均 60 秒で 1 日 6 回、ECR は約 7.4 GB |
| プレビュー | 0.60 | [Cognito Lite](https://aws.amazon.com/cognito/pricing/) の直接ログインは月間アクティブユーザー 1 万人の無料枠内で 0、[HTTP API](https://aws.amazon.com/api-gateway/pricing/) と [Lambda](https://aws.amazon.com/lambda/pricing/)（512 MB × 平均 0.5 秒 × 1 万回）に 0.10、[Amplify](https://aws.amazon.com/amplify/pricing/) の ZIP 配信・通信に 0.50 を配分 |
| 共通 | 1.20 | 既存の予測台帳とプレビューの [S3](https://aws.amazon.com/s3/pricing/)、ログ、定期実行、既存の分類用シークレットなどの予備費 |
| 告知分類・予備 | 1.50 | 外部 API 等の変動費に割り当てる。プレビューからの呼び出しはない |

計 4.57 米ドル。仮に 1 ドル 165 円、税込み換算の余裕を 10% として約 829 円。開発環境の費用は別。CDK から Gen 3 Basic の適用を確認できないため、[東京の Amplify 従量料金](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSAmplify/current/ap-northeast-1/index.json)で 1 GB の配信を 0.15 米ドル、保管を 1 GB 月 0.023 米ドルと見込み、ローカルでビルドする。実行時間や転送量によって変わり、月 1,000 円を保証しない。AWS Budgets の既存通知はアカウント全体用で、この展示の予算超過を検知できない。利用中は API Gateway の Count・5xx、Lambda の Duration、CloudWatch Logs の IncomingBytes と請求明細、外部 API の利用額を確認し、超過見込み時はプレビューを停止する。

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

## Cognito でのログイン

[CDK](../infra/cdk/preview.ts) が Amplify の手動配備用ブランチと、このプレビュー専用の Cognito ユーザープールを作る。静的な HTML・JavaScript・CSS は公開される。分析用 JSON は含めず、ログイン後に API から取得する。Amplify の Basic 認証と共有コードは廃止した。

1. 管理者はスタック出力 `UserPoolId` のプールにチームのメンバーを 1 人ずつ作成する。ユーザー名と一時パスワードを設定する。自己登録は無効。招待メールを送らない場合、初回パスワードは本人だけが受け取れる手段で渡す。暗号化パラメータで渡した場合はログイン後に初回用パラメータを削除する。
2. `WebOrigin` で「Cognito でログイン」を選ぶ。初回パスワードは 7 日間有効。初回サインイン時に本人が 12 文字以上の新しいパスワードに変更する。期限切れや紛失時は管理者が一時パスワードを再発行する。
3. 終了時は右上の「ログアウト」を選ぶ。画面は更新トークンの失効を要求し、メモリから認証情報を消して Cognito のセッションを終了する。単に再読み込みした場合は再度ログインボタンを押す。Cognito のセッションが残っていれば再入力は不要。
4. 利用を終えたメンバーはユーザープールで無効化する。署名検証だけでは発行済みのアクセストークンの失効は即時反映されず、有効期限まで最長 10 分は API を利用できる。緊急停止は末尾の手順を使う。

[認可コードと PKCE](https://docs.aws.amazon.com/cognito/latest/developerguide/using-pkce-in-authorization-code.html) を使い、ブラウザにクライアントシークレットを渡さない。リダイレクトをまたぐ認可リクエストの状態は sessionStorage、取得したトークンはメモリに保持する。戻り先はプレビューのルート URL のみ。更新トークンは 1 時間有効。認証情報や認可コードを含む URL はログや Git に残さない。 [ログイン画面](images/aws-preview-access.png)

API Gateway の [JWT オーソライザー](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html) は GET 全 12 経路で発行元、署名、有効期限、アプリクライアントと `toyama-preview/read` スコープを検証する。Lambda も認証済みのクレームからアクセストークンの種別、クライアント、スコープを確認し、許可 Origin 以外を拒否する。拒否したリクエストにも料金が発生し得る。ステージで秒間 15・バースト 40 を目安に制限する。Lambda の S3 権限は専用バケットの一覧と `snapshots/synthetic-v1/` の読み取りに限る。ログ保持は 7 日。実データは投入しない。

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
VITE_TEAM_PREVIEW=true VITE_API_ORIGIN="$api" \
  VITE_COGNITO_POOL_ID="$(preview_output UserPoolId)" \
  VITE_COGNITO_CLIENT_ID="$(preview_output ClientId)" \
  VITE_LOGIN_ORIGIN="$(preview_output LoginOrigin)" \
  npm --prefix apps/web run build -- --outDir "$work/web"
(cd "$work/web" && python3 -m zipfile -c "$work/web.zip" index.html assets)
```

Amplify コンソールで出力 `WebAppId` のアプリを選び、全 API 経路に JWT 認証があることを確認した上で `preview` に `web.zip` を[手動配備](https://docs.aws.amazon.com/amplify/hosting/userguide/manual-deploys.html)する。更新時は画面のビルドと ZIP 配備だけを繰り返せる。切り戻しは同じ Cognito 設定の検証済み ZIP を同じブランチに再配備する。旧共有コード版は現在の API に接続できない。今回の配備では同じ手動配備 API を SDK から使用した。API の版は固定しており `current.json` を投入しない。

## 実環境での確認

2026-12-14 に東京のスタックを更新した。既存の Amplify URL、API、非公開 S3 の 18 ファイルを維持し、共有コード用のシークレットを撤収した。Chromium で次を確認した。

- 不正な認可コールバックを拒否し、URL からコードを除去。320 px 幅でもログイン画面に横スクロールがない。
- 検証用ユーザーの初回パスワード変更後、PKCE でログイン。全 12 経路で 200 と `x-snapshot-version: synthetic-v1` を確認。未認証は全経路で 401。ID トークン、不正なトークン、許可以外の Origin を拒否。
- 3 地点の表示、5 月 4 日の 10 時台から 11 時台への変更、電停の予定 2 本/時を確認。ログアウト時に更新トークンの失効が 200 になり、再ログインで認証を要求した。検証用ユーザーは削除済み。

![プレビューで合成データを使い、11 時台の人流と電車を比較](images/aws-preview-pulse-tram.png)

## 停止・撤収

緊急時は対象スタックの `ApiFunctionName` の予約済み同時実行数を 0 にし、Amplify の preview ブランチを停止・削除する。通常の撤収では先に `SnapshotBucketName` を控え、対象を再確認して CDK の `destroy -c deployMode=preview ToyamaPulsePreview` を行う。専用ユーザープールの全ユーザーとログも削除される。スタック外で初回用パラメータを作成した場合は別途削除する。保持された専用 S3 バケットは合成データだけであることを確認後、旧版と削除マーカーを含めて空にし、削除する。URL と API の停止を確認する。共有の CDKToolkit、日次予測用スタック・台帳は撤収対象に含めない。通信断時は[ローカルの検証手順](loop-harness.md)を利用する。
