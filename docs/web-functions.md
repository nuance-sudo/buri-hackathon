# 分析 API の Lambda Web Functions 比較

2026-12-15 時点で [#46](https://github.com/nuance-sudo/buri-hackathon/issues/46) の候補は合成データ専用です。[チーム限定プレビュー](aws-preview.md) は API Gateway HTTP API と Lambda を継続します。[判断と切り戻し](adr/0008-aws-hackathon.md#基本構成と移行順) を参照してください。

## 比較対象

| 項目 | 現行 | Web Functions 候補 |
| --- | --- | --- |
| HTTP | API Gateway のイベントを共通ルーターへ渡す Node.js 24 の Lambda | Node.js 24 の HTTP サーバーでパスと重複を含むクエリを渡す |
| 合成版 | S3 の配信用 JSON と共通 12 経路 | 同じルーターと S3 Repository。合成版以外のデータは配信しない |
| チーム向け実測版 | Linux x64 の DuckDB、固定 ZIP と日次 ZIP、期間制限、認証付きの追加経路 `GET /forecast` | DuckDB と日次更新は未移植。`/forecast` は 404 |
| 認証 | プレビューでは Cognito JWT、読み取りスコープ、指定 Origin | 試験は HomeRegion の IamAuth。署名付き GET の成功だけではブラウザーの JWT 認証を代替できない |
| 費用 | HTTP API のリクエスト、Lambda のリクエストと実行時間・割当メモリ | リクエスト、アクティブ CPU、環境稼働中のメモリ使用量。同時処理時の共有分を含めて測定が必要 |

料金比較では転送、S3、ログ、認証の費用も同じ期間・負荷で集計します。[Lambda 料金](https://aws.amazon.com/lambda/pricing/) · [API Gateway 料金](https://aws.amazon.com/api-gateway/pricing/)

## 再現と判定方法

[ハーネスの導入](loop-harness.md) 後、Node.js 24 で実行します。

```sh
make verify
make verify-emulator
make logs-emulator
```

- Stage 1 は `tests/web-function.test.ts` で、ファイルに保存した同じ合成入力を現行ハンドラーとループバックの HTTP サーバーに渡します。共通 12 経路のステータス、アプリが設定するヘッダー、リクエスト ID を除く JSON を比較します。400・404・405・未投入 503、重複引数、欠測と 0、TRAM、駐車場・メッシュ、同時読み取り、v1 → v2 → v1 と v1 固定が対象です。
- Stage 2 の `web-revisions.log` は小さな専用 ZIP で Web Function の作成、署名付き GET、リビジョン固定・切り替え・切り戻しを確認します。署名のサービス名は `lambda` で、空ボディの SHA-256 を付けます。Emulator が待ち受け先を渡さない場合に限り、この試験用 ZIP はループバックを使います。
- `web-bundle.log` と `web-local-s3.log` は比較対象の ZIP を作り、実際の `index.js` をローカルの別プロセスで起動した結果です。ランタイム変数を模擬し、Emulator の S3 に対して現行 API と同じ応答検査を実行します。current が v2 のときと、v1 に固定したときの地点名・メッシュ・版ヘッダーを区別します。[操作別の実測と制約](aws-emulator-spike.md#合成データによる追加検証) も確認してください。

単独でのビルドは `npm run build:lambda -- --web` です。`dist/web-function/analytics-web.zip` に SDK を含めます。起動には [Lambda が渡す待ち受け先とランタイム変数](https://docs.aws.amazon.com/lambda/latest/dg/web-functions-configuration.html)、専用の `SNAPSHOT_BUCKET` が必要です。`SNAPSHOT_POINTER_KEY` は既定で `snapshots/current.json`、`SNAPSHOT_VERSION` があれば指定版を読みます。`ALLOWED_ORIGIN` は CORS の応答設定です。外部からのアクセス制御は [エンドポイントの認証](https://docs.aws.amazon.com/lambda/latest/dg/web-functions-endpoint-access-control.html) で別途行います。通常のローカル開発は [既存の起動手順](api-contract.md#ローカルで実行) を使います。

## 実 AWS で残る確認

実 AWS の追加検証は事前承認後に、東京の隔離した試験環境で実施します。既存のチーム環境とデータは使いません。

1. 同じ実データ相当の行数・サイズの合成版を双方で読み、初回、同一版の再訪、同時アクセスを分けて測ります。データ量、成功率、応答時間の分布、ピークメモリ、実行量、料金を記録します。起動失敗やメモリ超過も記録し、少量の fixture から実測版の性能を推定しません。
2. 実ランタイムで ZIP を起動し、署名の有無、権限不足、別 Origin、OPTIONS、認証済みブラウザーでの読み取りを確認します。IAM の署名鍵をブラウザーに埋め込みません。既存の JWT と同等の利用者制限、実測版の DuckDB と予測経路を確認できるまで移行を保留します。
3. 固定リビジョンと固定データ版を別々に戻し、応答を再確認後、試験のリソースと残存ログを確認して撤収します。
