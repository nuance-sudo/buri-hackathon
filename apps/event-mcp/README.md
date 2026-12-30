# 勘ぶり。のイベント候補受付

[判断と範囲](../../docs/adr/0010-event-intake.md) ／ [探索手順](SKILL.md) ／ [候補ページ](sources.json)

## ローカル検証

Node.js 24、npm、zip を使う。リポジトリのルートで実行する。

```sh
npm --prefix apps/event-mcp ci
npm --prefix apps/event-mcp test
npm --prefix apps/event-mcp run build
python tools/aws-emulator/event_mcp.py
```

最後のコマンドは boto3 と [AWS Emulator](../../docs/aws-emulator-spike.md) が必要。ZIPを展開しローカルのNodeで起動、専用の一時アカウントで認証・S3再送を検査する。AWSのWeb Functionサービス自体は起動しない。

## 接続する場合

1. 専用の非公開バケットと、32バイト以上の乱数をhex化した専用トークンのシークレットを用意する。SecretString は文字列そのもの。コードやBotの会話には貼らない。
2. 実行ロールは対象シークレットの secretsmanager:GetSecretValue、専用バケット内の events/raw/grok-x/*、events/raw/grok-web/*、events/sources/candidates/*、events/sources/issues/*、events/test/* に s3:PutObject のみを付与する。必要なログ権限を別途付ける。マスタへの書込・一覧取得・削除権限は付与しない。
3. 東京の独立した Lambda Web Function で dist/intake.zip の index.js を Node.js 24 で起動する。環境変数 EVENT_BUCKET と TOKEN_SECRET_ARN を指定。HomeRegion、ApplicationManaged、手動配備。公開URLのため上限・監視を設定し、認証なしの POST /mcp が401になることを確認する。失効の反映は最長60秒。
4. Grok Bot のリモートMCPに HTTPS の /mcp と Authorization ヘッダー（Bearer と半角空白の後にトークン）を登録する。ブラウザ由来の Origin 付き要求は拒否する。まず list_venues、次に試験用IDで空配列の保存と再送を試す。Botの承認や利用枠を確認してから、[手順](SKILL.md)を保存する。

## ルーチン設定文

- 初回の翌日から7日間、毎日08時と19時（Asia/Tokyo）に toyama-discovery のイベント探索を実行する。初日と最終日を確認し、14枠で停止する。
- 毎週月曜10時（Asia/Tokyo）に同じ手順の収集元探索を実行する。試験中は1回で停止する。

各枠で別担当が同範囲の公式調査をBotの結果を見る前に保存する。試験終了時に両方の停止を確認する。
保存例は save_event_candidates の引数。

```json
{"run_id":"test-20010210-0800","status":"success","discovered_by":"grok-web","items":[]}
```

サーバーは各入力を pending で時刻付き保存する。同じ実行枠かつ同じ配列順・内容の再送は duplicate、訂正は別ファイル。実行記録は各ファイルに同梱する。未着の枠は障害として別途確認する。初回発見は後続の照合時に開催回別の最初の fetched_at を採る。公表日時不明は厳密な予測評価から外す。

## v2 を AWS なしで試す

Node.js 24 を使用する。npm run sandbox:build で dist/kanburi-sandbox.cjs を生成する。実行先はBotのクラウド。手元の localhost は共有しない。

1. `node kanburi-sandbox.cjs --smoke` で合成の[開催回](sample.json)を同一プロセスのMCPクライアントから2回送信。5ツール、storage=memory、saved → duplicate と同一IDを確認する。
2. `node kanburi-sandbox.cjs --sample` で形式を確認し、公開告知1件を入力にして `node kanburi-sandbox.cjs --validate candidate.json` を実行。形式検査だけで、真偽や同一イベントの判定はしない。
3. 独立したMCP接続を試す場合は stdio のコマンドを node、引数をクラウド内の当該 cjs の絶対パスだけにする。MCPで list_venues と save_event_candidates を呼ぶ。サンドボックスは受付IDだけを最大100件保持し、終了時に消える。承認やNodeの利用可否は環境依存。
4. 実環境での試験時は run_id の先頭を test- にする。events/test/ 以下に保存し、通常の集計から除く。リモートMCPで storage=test を確認後、運用開始時にだけ通常IDに切り替える。

候補は従来の必須項目を維持し、保存版を2へ更新。観測の項目定義は [observations.ts](observations.ts) にある。旧 expected_attendance は対象範囲不明の参考値。observations との見込みの二重登録は拒否する。
