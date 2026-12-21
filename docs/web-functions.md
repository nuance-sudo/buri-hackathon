# 分析 API の Lambda Web Functions 比較

現在の公開版は [DuckDB での再比較後に Web Functions へ移行](duckdb-web-test.md#公開版への反映結果)しました。以下の「現行」は 12 月 15 日時点の構成です。

2026-12-15 に [#46](https://github.com/nuance-sudo/buri-hackathon/issues/46) の比較を終了し、[チーム限定プレビュー](aws-preview.md)は API Gateway HTTP API と通常の Lambda を継続することにしました。ここでは合成データ専用の検証手順と結果を記録します。Web Functions の前段に API Gateway を配置する案と Hono の導入は試験の対象外です。今回の構成ではいずれも採用しません。[判断の記録](adr/0008-aws-hackathon.md#基本構成と移行順)

2026-12-21 に [DuckDB と合成 Parquet のローカル比較](duckdb-web-test.md) を追加しました。以下は以前の JSON 版を東京で測った記録です。

## 比較対象

| 項目 | 現行 | Web Functions 候補 |
| --- | --- | --- |
| HTTP | API Gateway のイベントを共通ルーターへ渡す Node.js 24 の Lambda | Node.js 24 の HTTP サーバーでパスと重複を含むクエリを渡す |
| 合成版 | S3 の配信用 JSON と共通 12 経路 | 同じルーターと S3 Repository。合成版以外のデータは配信しない |
| チーム向け実測版 | Linux x64 の DuckDB、固定 ZIP と日次 ZIP、期間制限、認証付きの追加経路 `GET /forecast` | DuckDB と日次更新は未移植。`/forecast` は 404 |
| 認証 | プレビューでは Cognito JWT、読み取りスコープ、指定 Origin | 試験は HomeRegion の IamAuth。署名付き GET の成功だけではブラウザーの JWT 認証を代替できない |
| 費用 | HTTP API のリクエスト、Lambda のリクエストと実行時間・割当メモリ | リクエスト、アクティブ CPU、環境稼働中のメモリ使用量。同時処理で共有する環境の使用量を集計 |

継続運用の見積もりでは転送、S3、ログ、認証の費用も加えます。[Lambda 料金](https://aws.amazon.com/lambda/pricing/) · [API Gateway 料金](https://aws.amazon.com/api-gateway/pricing/)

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

## 東京での比較結果

2026-12-15 に東京の一時環境で、合成版の API Gateway HTTP API ＋ Lambda と Web Functions を比較しました。**チーム限定プレビューは現行構成を継続します。** 1 か月分では Web Functions の初回応答が短くなりましたが、ブラウザーが送る事前確認を通せず、大きい版を安定して読み込めませんでした。

### 条件

両方とも Node.js 24 で、同じ非公開 S3 の JSON を使いました。比較対象は現行の合成版のコードです。実測プレビューの Cognito、DuckDB、日次予測、実データは使用していません。試験用 API は双方とも IAM 署名を必須にし、実行ロールは合成版の読み取りと専用ログ書き込みに限定しました。Web Functions は HomeRegion、同時処理は環境あたり最大 4、最大 2 環境、リビジョンの自動配備は無効です。

`npm run fixture:build` と `npm run snapshot:export` で作った合成版を基に、27 カメラ・39 電停へ拡大しました。追加した地点 ID と JST の日時を自然キーに合わせ、人流明細、気象結合済み人流、電停、カレンダー、地点を拡張し、ファイルごとに件数と SHA-256 を更新しました。集計済みプロファイルなどは元の合成版のままです。以下は負荷の比較に限り、実データの数値や全経路の意味的な整合性を検証する入力には使いません。

| 入力 | 人流明細・気象結合表の各行数 | 電停の行数 | マニフェストを含む配信量 |
| --- | ---: | ---: | ---: |
| 5 月分 | 20,088 | 30,888 | 46.71 MB |
| 年内分（1 月 1 日〜12 月 14 日） | 225,504 | 326,664 | 511.50 MB |
| 過年度込み | 898,896 | 326,664 | 1,598.33 MB |

`npm run build:lambda` と `npm run build:lambda -- --web` の ZIP を使い、`GET /pedestrian-counts?dateFrom=2026-05-04&dateTo=2026-05-04&locationId=SYN_CAM_01` を送信しました。毎回新しい HTTPS 接続で送信開始から本文受信までを計測し、署名作成時間は除外しました。初回 1 件、再訪 5 件、3 件同時を各 1 組です。初回が失敗した条件では再訪と同時測定を省きました。少数の測定値のため、一般的な性能差や本番の応答時間は推定できません。

### 5 月分の結果

| 方式 | 初回 | 再訪の中央値（範囲） | 3 件同時の中央値（範囲） |
| --- | ---: | ---: | ---: |
| Lambda 512 MiB ＋ HTTP API | 8,684 ms | 93 ms（59〜141） | 101 ms（63〜138） |
| Web Functions | 1,791 ms | 78 ms（68〜88） | 54 ms（46〜85） |

両方とも 9 件すべて 200 で、版ヘッダー、24 時間分の件数、10 時の値 15、本文のハッシュが一致しました。Lambda の最大メモリ使用量は 335 MB でした。Web Functions のメモリは環境単位で報告され、同じ計測区間に年内分の読み込みが含まれます。5 月分だけのピークは分離できません。

### 認証と CORS

- どちらも未署名の GET は 403、署名付き GET は 200 でした。別 Origin の署名付き GET は HTTP API で許可 Origin ヘッダーなし、Web Functions で指定済みの許可 Origin を返し、どちらも要求元の別 Origin とは一致しませんでした。
- ブラウザーの事前確認を模して、GET と authorization ヘッダーを指定した未署名 OPTIONS を送りました。HTTP API は 204 で、許可した Origin にだけ許可ヘッダーを返しました。Web Functions の IamAuth は許可 Origin でも 403 です。現行ブラウザーの認証経路をこの構成で置き換えることはできません。Cognito JWT による利用者別の認可、認証済みブラウザーの実操作、別の IAM 利用者による拒否試験は行っていません。

### 年内分と過年度込み

年内分では、合成版の通常設定（512 MiB、25 秒）の Lambda が上限までメモリを使い、25 秒でタイムアウトしました。2,048 MiB に増やしても 14.7 秒で HTTP 500 となり、ログに `Runtime.OutOfMemory` が残りました。Web Functions も 25 秒の試験では 504 でした。追加試験は通常 Lambda が 3,008 MiB、Web Functions が 60 秒です。両方とも空のキャッシュから始めました。別の起動条件であり、タイムアウトだけが成否を分けたとは判断できません。

| 年内分の追加試験 | 初回 | 再訪 5 件 | 3 件同時 | 成功 |
| --- | ---: | --- | --- | ---: |
| Lambda 3,008 MiB ＋ HTTP API | 17.39 秒 | 中央値 104 ms（83〜617 ms） | 中央値 122 ms（83〜176 ms） | 9/9 |
| Web Functions（60 秒） | 17.04 秒 | 1 件は 17.37 秒で成功、4 件は 503 | 中央値 17.55 秒（17.43〜17.56 秒） | 5/9 |

追加試験で Lambda の最大メモリ使用量は 1,971 MB でした。Web Functions の計測区間のピークは 2,064 MB でした。成功した応答の本文と年内分の版ヘッダーは一致しました。Web Functions の再訪では失敗が過半数を占めるため、成功と失敗を混ぜた中央値は示していません。503 の個別の原因は特定していません。

過年度込みの JSON は 2,048 MiB の Lambda で 500、Web Functions で 503 でした。通常 Lambda と Web Functions のログでメモリ不足を確認しました。さらに人流明細 1 ファイルは 739,688,082 バイトあり、手元の Node.js 24.23.0 でもアダプターと同じ `TextDecoder` による一括変換で `ERR_STRING_TOO_LONG` を再現しました。文字列長の上限は 536,870,888 文字でした。メモリの増量だけではこの制約を解消できません。現行プレビューは Parquet を DuckDB で検索しており、この JSON 全件展開は使いません。

### 実行量と費用の概算

東京の [Lambda 単価表](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSLambda/current/ap-northeast-1/index.json) と [HTTP API 単価表](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonApiGateway/current/ap-northeast-1/index.json) の 2026-12-10 公開分を使いました。初回試験は 12:45 以上 12:48 未満、追加試験は 12:49 以上 12:52 未満（いずれも UTC）の 3 分間ずつです。失敗、認証、切り戻しの確認を含む各方式の試験分で、負荷と成功数は同一ではありません。

| 試験 | HTTP API ＋ Lambda | Web Functions |
| --- | --- | --- |
| 初回 | API 26 件、Lambda 23 回、85.029 GB 秒。約 0.00146 USD | 17 件、CPU 23.530 秒、環境稼働 157.106 秒。約 0.00212 USD |
| 追加 | API 10 件、Lambda 10 回、60.189 GB 秒。約 0.00102 USD | 14 件、CPU 78.278 秒、環境稼働 264.018 秒。約 0.00480 USD |

通常 Lambda は REPORT の課金時間と割当メモリに 0.0000166667 USD/GB 秒を適用し、1 件あたり Lambda 0.0000002 USD、HTTP API 0.00000129 USD を加えました。Web Functions は [CloudWatch の環境別指標](https://docs.aws.amazon.com/lambda/latest/dg/web-functions-monitoring-metrics.html) の CPU 秒に 0.0000322421 USD、メモリの GB 秒に 0.0000042688 USD、1 件に 0.0000003 USD を適用しました。メモリは両区間ともピーク 2,064 MB が稼働中ずっと続くと仮定した概算です。実測した瞬間ごとのメモリ消費ではありません。

2026-12-15 12:52 UTC 取得時点の値です。指標の反映遅延があり、時間外の稼働、S3、ログ、転送、無料枠、税は含めていません。請求確定額や月額の予測には使えません。

### 切り戻しと撤収

過年度込みから 5 月分にポインターを戻すと通常 Lambda は復旧しましたが、Web Functions は最初のリクエストで 503 を返しました。追加試験でも年内分から戻した直後は同じ結果でした。データを戻すだけで即時に復旧するとは限りません。

追加試験でポインターを小さな元の合成版に変え、`SNAPSHOT_VERSION` で 5 月分に固定した別リビジョンへ 100% 切り替えると、`/health` が 5 月分を返しました。元のリビジョンへ 100% 戻すと元の合成版、最後にポインターを戻すと 5 月分を返し、3 回とも 200 でした。実際の復旧ではレスポンスの版を確認します。

構築時に Web Functions のレート上限 8 件/秒が拒否され、最小の正値 100 件/秒に直しました。IAM の反映遅延は待機と再試行で解消しました。通常 Lambda の 4,096 MiB 指定はこの試験アカウントで拒否されたため、示された上限 3,008 MiB で測りました。失敗した試行を含め、試験用リソースは各回で撤収しました。
