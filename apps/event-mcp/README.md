# 勘ぶり。のイベント候補受付

[判断と範囲](../../docs/adr/0010-event-intake.md) ／ [探索手順](SKILL.md) ／ [候補ページ](sources.json)

## ローカル検証

Node.js 24、npm、zip を使う。リポジトリのルートで実行する。

```sh
npm ci  # 受付と原本読取で共有する時刻ルールの Zod 依存
npm --prefix apps/event-mcp ci
npm --prefix apps/event-mcp test
npm --prefix apps/event-mcp run build
python tools/aws-emulator/event_mcp.py
```

最後のコマンドは boto3 と [AWS Emulator](../../docs/aws-emulator-spike.md) が必要。ZIPを展開しローカルのNodeで起動、専用の一時アカウントで認証・S3再送を検査する。AWSのWeb Functionサービス自体は起動しない。

集計を有効にした場合、集計 Lambda は `EVENT_BUCKET` から X・Web の原本を読み、別の `EVENT_OUTPUT_BUCKET` に `events/derived/map-events.json` を書く。MCP 自体は配信用バケットにアクセスしない。[初回集計と配信の確認](../../docs/aws-preview.md#公開するイベントの更新)

## 専用CDKスタックを検証する

[KanburiEventMcp](../../infra/cdk/event-mcp.ts) は東京リージョン専用。上記のアプリのビルド後、ルートから以下を実行する。既存の CDK アプリには追加していない。専用エントリーポイントを明示する。

```sh
(
  set -e
  cd infra/cdk
  npm ci
  npm run build
  node --test dist/*.test.js
  npm run synth -- --app 'node dist/event-mcp.js' KanburiEventMcp --output cdk.out/event-mcp --quiet
)
```

[CDKテスト](../../infra/cdk/event-mcp.test.ts) は合成用の小さなZIPで権限とリソースを検査する。上記の synth では実際にビルドした dist/intake.zip だけを配備資産にする。出力先は infra/cdk/cdk.out/event-mcp/KanburiEventMcp.template.json。既存スタック、AWSの認証情報、トークンの入力は不要。synth はデプロイしない。

## 将来の手動導入

1. 対象アカウントの東京環境が標準 CDK bootstrap 済みであること、承認された配備先と費用上限を確認する。コード用に CDK が別のバージョン付きバケットと転送・削除用リソースを管理する。カスタマー管理 KMS キーを使う bootstrap ではこのコード配備方式を使用できない。
2. 東京の自動反映を維持するには、`KanburiPublic` の出力 `SnapshotBucketName` を `snapshot_bucket` に設定し、ルートで `npm run events:lambda` を実行する。配備が承認された時だけ、infra/cdk から `./node_modules/.bin/cdk deploy --app 'node dist/event-mcp.js' KanburiEventMcp -c eventAreas=true -c eventOutputBucket="${snapshot_bucket:?}" --exclusively --require-approval any-change` を実行する。コード変更時は先にアプリを再ビルドする。配備したリビジョンに通信の100%が向く。
3. 出力は McpUrl、CandidateBucket、RevisionId。McpUrl は /mcp を含む。ApplicationManaged のためエンドポイント自体は公開され、認証はアプリが行う。CDK の公開警告は想定内。認証なしの POST が401になることを確認し、認証なしで成功したら利用を停止する。
4. 専用トークンは作成時に Secrets Manager が64文字の小文字16進数で自動生成する。環境変数 EVENT_BUCKET は候補バケット名、TOKEN_SECRET_ARN は専用シークレットの ARN。将来の接続時はスタックのリソース一覧から Bearer のシークレットを特定し、権限のある担当者だけがコネクタの秘密設定に登録する。値をチャット、コマンド引数、ログ、PRに貼らない。変更後のキャッシュは最長60秒。自動ローテーションは設定していない。
5. 接続試験は Streamable HTTP と Bearer 認証を使い、list_venues → テスト用IDの空配列保存 → 同じ内容の再送の順に行う。storage=test と saved → duplicate を確認する。ブラウザ由来の Origin 付き要求は拒否する。

実行ロールが許可するのは専用シークレットの GetSecretValue、専用ログへの CreateLogStream と PutLogEvents、候補用バケット内の以下への条件付き PutObject のみ。単一PUTに If-None-Match が必要で、アプリは * を指定する。

- events/raw/grok-x/*、events/raw/grok-web/*
- events/sources/candidates/*、events/sources/issues/*
- events/test/*

候補バケットはパブリックアクセスをすべて遮断し、ACLを無効化する。通信はTLS必須、保存時はSSE-S3。関数には候補の一覧・読取・削除、マスタへの書き込みを許可しない。ログは7日間保持する。最大2環境、各2並列、15秒でタイムアウトし、エンドポイントは毎秒100リクエストを上限とする。日額の上限ではない。緊急時は対象エンドポイントの RateLimit を0にして停止し、次の配備前に設定を確認する。スタック削除後も候補バケットとシークレットは残るため、不要になったら別途削除を判断する。

## ルーチン設定文

- 初回の翌日から7日間、毎日08時と19時（Asia/Tokyo）に toyama-discovery のイベント探索を実行する。初日と最終日を確認し、14枠で停止する。
- 毎週月曜10時（Asia/Tokyo）に同じ手順の収集元探索を実行する。試験中は1回で停止する。

各枠で別担当が同範囲の公式調査をBotの結果を見る前に保存する。試験終了時に両方の停止を確認する。
保存例は save_event_candidates の引数。

```json
{"run_id":"test-20010210-0800","status":"success","discovered_by":"grok-web","items":[]}
```

サーバーは各入力に受信時刻を付けて保存する。旧記録の verification は無視する。同じ実行枠かつ同じ配列順・内容の再送は duplicate、訂正は別ファイル。実行記録は各ファイルに同梱する。未着の枠は障害として別途確認する。初回発見は後続の照合時に開催回別の最初の fetched_at を採る。公表日時不明は厳密な予測評価から外す。

## v2 を AWS なしで試す

Node.js 24 を使用する。npm run sandbox:build で dist/kanburi-sandbox.cjs を生成する。実行先はBotのクラウド。手元の localhost は共有しない。

1. `node kanburi-sandbox.cjs --smoke` で合成の[開催回](sample.json)を同一プロセスのMCPクライアントから2回送信。5ツール、storage=memory、saved → duplicate と同一IDを確認する。
2. `node kanburi-sandbox.cjs --sample` で形式を確認し、公開告知1件を入力にして `node kanburi-sandbox.cjs --validate candidate.json` を実行。形式検査だけで、真偽や同一イベントの判定はしない。
3. 独立したMCP接続を試す場合は stdio のコマンドを node、引数をクラウド内の当該 cjs の絶対パスだけにする。MCPで list_venues と save_event_candidates を呼ぶ。サンドボックスは受付IDだけを最大100件保持し、終了時に消える。承認やNodeの利用可否は環境依存。
4. 実環境での試験時は run_id の先頭を test- にする。events/test/ 以下に保存し、通常の集計から除く。リモートMCPで storage=test を確認後、運用開始時にだけ通常IDに切り替える。

候補は従来の必須項目を維持し、保存版を2へ更新。観測の項目定義は [observations.ts](observations.ts) にある。旧 expected_attendance は対象範囲不明の参考値。observations との見込みの二重登録は拒否する。

## 翌日予測用の収集

受付更新後に [合成例](sample.json) をサンドボックスで検査し、接続先の tools/list で programme.kind の last_entry・exit と programme.evidence を確認する。[探索手順](SKILL.md) で Grok の toyama-discovery を更新し、朝夕のルーチンに以下を追記する。時間、終了日、収集元探索の設定は維持する。

> 送信前に「予測用の補足調査」を実施し、翌日分の開場・受付・本編・最終入場・退場開始と出典、会場入口、入場方法、規模と集計範囲を確認する。X と Web ごとに保存件数と項目別の取得件数を報告する。

last_entry と exit では venue と evidence が必須。対象時刻は programme.start_at、告知の時刻は evidence.published_at、確認時刻は evidence.observed_at、受付時刻は原本の fetched_at で区別する。予測の事前比較では、公表・確認・受付がすべて発行締切以前の情報に限る。公表時刻不明や出典のない旧形式は探索用に分ける。追加情報は非公開の受付原本に残し、地図には配信しない。日次予測への自動適用は行わない。

## 日別時刻の収集を切り替える手順（#218）

[送信例](sample-hours.json) は [ADR 0014](../../docs/adr/0014-event-hours.md) のエコリンクを使う固定入力。取得日時と実行枠は合成値で、実際の収集記録には使わない。ルートで以下を実行する。

```sh
npm --prefix apps/event-mcp run sandbox:build
node apps/event-mcp/dist/kanburi-sandbox.cjs --validate apps/event-mcp/sample-hours.json
npm test -- tests/event-hours.test.ts
npm run build
node apps/event-mcp/hours-check.mjs
```

1. 切替前に登録済みの探索手順と朝夕の設定文を控える。新しい受付、原本読取、集計、配信、画面の対応がすべてそろうまで本番設定は維持する。今回の集計は mapData の hours にだけルールを返し、配信 v1 には含めない。
2. 対応後に tools/list で hourRules を確認する。テスト枠で X と Web 各経路の告知、送信引数、受付原本、集計結果を照合する。test- 枠は通常集計から除外されるため、検証用コピーだけで run_id を合成値に差し替えてローカルで再生する。出典URL・取得日時・会場・公演・例外日・未保存件数を比較する。
3. Grok の toyama-discovery を [探索手順](SKILL.md) に更新する。登録済みの朝夕のイベント探索に「日別の開催時刻の新形式を使用し、X・Web の各告知から hourRules を収集する」を追記し、実行時刻・停止日が変わっていないことを確認する。収集元探索は変更しない。
4. 初回の発見数・保存数、例外日の根拠と再集計を確認する。誤転記や受付失敗があれば朝夕の指示と探索手順を控えた版に戻し、新形式の読取は残す。未保存分と訂正内容を記録する。

### 照合記録

- 固定入力では冬休みの12/29は10〜19時、個別日の12/31・1/1は10〜17時を示す5ルールの保存・読取・集計を検査する。日付を渡して優先順位を解決する処理は後続。
- 実収集は未検証。#208 当時の同一配信版の原本と Grok の実出力が手元になく、欠落箇所は未特定。実測時は経路、実行枠、受付ID、照合した規則、欠落や誤抽出を合成試験と分けて記録する。
