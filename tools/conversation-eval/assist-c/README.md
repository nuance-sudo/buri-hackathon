# 勘ぶり。入力サポート C案の評価

PR #191（cdd5dbd6）を土台とする試験。公開画面の ConversationPanel には router を渡していない。Playwright で AssistPanel に注入して試す。既存のゲスト操作や Lambda の送信経路は変更しない。

自然文の入力が300ms止まると、質問文と表示の種類だけを対象に、操作、対象、文脈、検索要否の4問を1回で判定する。日付・時間・人流集計は既存処理に任せる。手動選択や入力変更後は古い返答を破棄する。検索候補で地図は自動更新しない。単日の催し1件に絞れた場合、会場に最も近い800m以内の観測地点、または明示された地点で、表示した時間帯の延べ通過数を示す。実測値はイベント来場者数を示さず、開催との因果は判定しない。

## 再現

既存リポジトリのルートで実行。Node 24、ルートと apps/web、tools/loop の npm 依存、Chromium、stickler-eval 1.1.0 が必要。下記は DuckDB 1.4.4 Linux x86_64 用。既に入手済みなら DUCKDB_FTS にファイルの絶対パスを指定する。

```sh
set -eu
npm run build
mkdir -p .artifacts
D=tools/conversation-eval/assist-c
T=$(mktemp -d "$PWD/.artifacts/c.XXXXXXXX")
curl -fsSL https://extensions.duckdb.org/v1.4.4/linux_amd64/fts.duckdb_extension.gz -o "$T/fts.gz"
echo "811fc7b0367f1fcfa9136d6ee6cc14be08515ddfcb01adf3baee7474ab3c1c8e  $T/fts.gz" | sha256sum -c -
export DUCKDB_FTS="$T/fts.duckdb_extension"
gzip -dc "$T/fts.gz" > "$DUCKDB_FTS"
node "$D/check.mjs"
node "$D/run.mjs" offline events "$T/offline"
python3 "$D/score.py" "$T/offline"
```

check.mjs は合成の会場・カメラ・通過数、固定判定と実際のDuckDBを使う。Chromiumを別途指定する場合は PLAYWRIGHT_CHROMIUM_EXECUTABLE を設定する。実モデルへの送信はない。

## SageMaker での実測

既存の assist-v1 と同じ環境で CONVERSATION_PROFILE、OPENAI_SECRET_ARN（東京）、EVAL_MAX_JPY（合計上限）、DECIDE_MAX_JPY（1回の費用上限見積もり）を事前設定する。キー本体は不要。live は有料。まず調整50問だけで通信と所要時間を確認する。結果は新規ディレクトリに保存する。失敗時の自動再送はない。

```sh
split=calibration
node "$D/run.mjs" live "$split" "$T/$split"
python3 "$D/score.py" "$T/$split"
```

- calibration 50問、holdout 100問は kanburi-ja-3。調整後に設定を固定し、holdout で再調整しない。
- events は前回の検索80問・65候補を固定。検索正解あり72問、対象なし8問。操作正解は試験用に追加し、曖昧な2問は操作の採点から除外。カメラを直接操作できた場合は検索が不要なため、検索命中率だけでUIの成功を判定しない。
- dialogue は既存開発用20会話の自然文111件。正解の直前状態から表示種類だけを渡す。誤りの連鎖や会話全体の成功率は測らない。
- 全区分を1回ずつ実行すると341回。予算は実行ごとに管理する。rows.jsonl に選択結果と候補、manifest.json に完了状況、score.json に集計を保存する。
- offline は検索を必ず行う固定判定。判定精度を採点しない。live は操作分類の一致数、確認数、判定・検索込みの時間を集計する。時間に入力待ち、ブラウザ表示、人流取得を含まない。初回検索に索引構築を含み、拡張ロードは含まない。
- 画面試験では実際のコンポーネント用にカタログを動的に組む。CLIでは前回の固定カタログを使う。CLIの live 結果をブラウザで自動再生する機能はない。

## 会話地図の48操作

[単発8問と4手の会話10件](flow/cases.tsv) を、アプリの入力パネルに順番に入力する。対象の切り替え時だけ初期化し、会話中に期待値を渡さない。M10の2手目は開催情報の先頭の人通りボタンを押す。地点名は実際のボタンから取得する。正解ラベルは採点時に読む。

Node 24、ルート、apps/web、tools/loop の依存とChromiumを準備し、リポジトリのルートから実行する。必要なら PLAYWRIGHT_CHROMIUM_EXECUTABLE を指定する。

```sh
npm run build
node tools/conversation-eval/assist-c/flow/run48.mjs
```

1280と390の両幅で、表示内容、地図への反映要求、更新の有無、ピークの算出と引き継ぎを検査する。幅を引数にして片方だけ実行できる。結果と画面画像は `.artifacts/event-flow/` に保存する。採点の失敗は終了コード1。開催日のボタン、入力途中の保留、時間指定つきの候補クリックも48操作の外で確認する。

パネルには合成の開催情報と日付別・地点別・時台別の通過数を渡す。ガウディ展は架空の催し。中央通りの14時台を欠測、15時台を0件とし、S08だけ前週のデータを除く。実際の地図描画、外部API、モデルは対象外。このテストは評価用のC案ルーターやDuckDBに依存しない。

状態と表示は別々に検査する。状態はパネルの反映要求を記録したもので、地図の描画完了を意味しない。各手のイベント名、表示種別、対象日、比較日、地点、時台、属性、更新回数を判定し、回答欄と日別欄の表示を照合する。M10では合成座標の最寄り地点が地下道南口になること、夕方300件から前週423件を引いた差が−123件になることも調べる。S01・S08は入力表で指定した360件を固定値でも確認する。旧形式の記録には回答欄だけのテキストがないので再実行が必要。

両幅の実行後に `node tools/conversation-eval/assist-c/flow/check-score.mjs` を実行すると、1280pxの記録からイベント名を消す、比較差の符号を変えるなどの8種類の誤りを検出できるか確認する。

### 公開設定の画面と会場への移動

[公開設定向けの画面テスト](../../loop/event-public.mjs) は48操作の外で、長期イベントの前週比較からの訂正、2地点比較とクリア後の順位、展示の略称から会場への移動を確認する。認証とAPI応答、開催情報、カメラ座標と件数は合成し、外部サービスには接続しない。通常版のゲスト経路を使う。評価版のルーターやログイン後のDecisionsの成績には含めない。

次の例はこのブランチ単体用。公開環境の認証情報は不要。ルートでビルド後、別のターミナルから最後のコマンドを実行する。

```sh
VITE_PUBLIC_SITE=true VITE_EVENT_AREAS=true VITE_MAP_BOOTSTRAP=true \
VITE_DIRECT_SPANS=true VITE_CONVERSATION_TRACE=true VITE_ASSIST_ANSWERABILITY=true \
VITE_API_ORIGIN=https://demo.test.lambda-web.ap-northeast-1.on.aws \
VITE_LOGIN_ORIGIN=https://toyama-preview-synthetic.auth.ap-northeast-1.amazoncognito.com \
VITE_COGNITO_POOL_ID=ap-northeast-1_synthetic VITE_COGNITO_CLIENT_ID=synthetic \
npm --prefix apps/web run build
python3 -m http.server 4293 --bind 127.0.0.1 --directory apps/web/dist
node tools/loop/event-public.mjs http://127.0.0.1:4293
```

[地図のスモークテスト](../../loop/tests/conversation-event-map.e2e.mjs) はオフライン地図で位置の変化、会場名の表示位置、概要と人流への復帰を確認する。実環境のタイル、認証済みの配信データ、実端末での表示は別途確認する。
