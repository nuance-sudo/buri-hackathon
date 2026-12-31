# 勘ぶり。の入力支援で回答可能性を判定する

PR #170 を取り込んだ `1bc01653fff28a74e75decfaa673246cdb24843c` 用の小規模な検証。Web の既定動作は維持する。検証時だけ C の即時反映条件を絞り、回答可否を追加で尋ねる。

[会話 API](../../../src/conversation/assist-b.ts) はリクエストに `answerability: true` があるとき、既存の8問に独立した9問目 `answerability` を加える。判定が必要な入力は9問をまとめて1回で送る。入力文、現在のカードと複数日かどうかだけを送り、ID・期待値・根拠・観測値・履歴を送らない。9問目の回答で分岐し、確信度の閾値は使わない。

| 9問目の選択肢 | 想定する処理 |
|---|---|
| direct | 既存の集計と UI で応答できる。地図更新前に従来の検証が必要 |
| clarify | 条件が不足している可能性がある。試験版ではまず Responses API に送り、解決しなければ質問する |
| reasoning | データはあるが追加集計や考察が必要。試験設定では Responses API へ進む |
| unsupported | データの範囲を説明する。例は売上や実人数 |

入力途中なら保留。direct と既存の要確認判定が衝突したら確認に回す。9問目の欠落・未知値は無効として停止する。

## 現在の動作

追加分析は休止中。Decisions の設定は従来どおりで、回答可否の判定を使う場合も Responses への追加送信は行わない。旧設定のモデル名だけが残っていても会話 API は Decisions の結果を返し、追加枠を消費しない。Web は追加分析用の選択条件や直前の分析を送らない。固定応答での確認には `node tools/assist/check-log.mjs --decisions-only` を使う。

## 検証用の C

Web ビルド時に `VITE_ASSIST_ANSWERABILITY=true` を指定する。ログイン後の入力サポートは自動で併用する。実際の通信には対応版の会話 API と既存の AI 利用設定が必要。通常ビルドは8問のまま。サーバーは8問と9問の両形式に対応する。依頼した形式と異なる応答は採用しない。

1. 日付と時刻が明確な2地点比較や、表示中の2地点を維持する「前日と比較」は端末で処理する。
2. 日時の不正や入力途中の文を保留する。売上・入店など、延べ通過数から答えられないと分かる依頼では範囲を説明する。
3. 時間帯が曖昧な語句、2地点の差を使う時刻探索、複数日を通したピーク、前週比較などを追加で Decisions に渡す。端末で時間の指定漏れや追加集計の必要性を検出したときは direct が返っても地図に反映しない。「退勤後」では時刻選択で復帰できる。
4. 追加分析を明示的に有効にした場合のみ、試験版 C は `responses: "include_clarify"` と `context` も送る。直前の集計に対する反転・前週・属性変更は、完了した `direct` でも追加分析する。9問目が `clarify` または `reasoning` で、入力途中・対象外の判定がなく、会話 API 側でも有効なら、[Responses API](../../../src/conversation/assist-responses.ts) を1回呼ぶ。端末だけが追加分析の必要性を検出した場合や、サーバー側で無効の場合は従来の案内まで。どちらも地図を維持する。旧 Web の `responses: true` は引き続き `reasoning` のみを送る。

## AWS で追加分析を試す

既存の[公開版の設定](../../../docs/aws-preview.md#一般公開版の準備)を使う。通常日のログイン会員向けで、ゲスト・イベント当日・静的デモは対象外。既定では追加分析は無効。

1. 会話 API の `OPENAI_SECRET_ARN` が指すキーで、同じプロジェクトから Decisions と Responses の両方に `gpt-6-luna` でリクエストできることを確認する。キーは Secrets Manager にのみ置く。ChatGPT の [API クレジット特典](https://developers.openai.com/api/docs/guides/chatgpt-api-credits)を使うときは、ChatGPT の設定の「請求」でこのキーの発行元組織を連携し、API Platform の Billing → Credit grants で付与を確認する。無料枠が尽きると購入済み残高も使われる。回数上限は金額の上限ではない。
2. **会話 API を先に更新する。** 旧 API は `context` を受け付けず 400 になる。東京の既存の配備先、`WEB_ORIGIN`、`VITE_COGNITO_POOL_ID`、`VITE_COGNITO_CLIENT_ID`、`OPENAI_SECRET_ARN` を設定したシェルで実行する。

```sh
unset TRIAL_TABLE TRIAL_END_MS STRANDS_ANALYSIS
export PUBLIC_EVENT=burikaigi2027
export ASSIST_RESPONSES_ENABLED=true ASSIST_RESPONSES_MODEL=gpt-6-luna
npm run conversation:web
npm --prefix infra/cdk run build
(cd infra/cdk && ./node_modules/.bin/cdk diff --app 'node dist/conversation-web.js' -c apiDistributionId="${api_distribution_id:?}" ToyamaPulseEventConversationWeb)
(cd infra/cdk && ./node_modules/.bin/cdk deploy --app 'node dist/conversation-web.js' -c apiDistributionId="${api_distribution_id:?}" ToyamaPulseEventConversationWeb)
```

3. [公開 API の保護](../../../docs/aws-preview.md#公開-api-の保護)に従い、CloudFront 利用時は両 API に `ApiOrigin` を使う。直結時は `ConversationOrigin` を `VITE_CONVERSATION_ORIGIN` に設定する。既存の公開版の接続先・認証・記録の設定を維持し、以下のように Web をビルドして `apps/web/dist` の中身を Amplify の `preview` に配備する。

```sh
VITE_ASSIST_RESPONSES_ENABLED=true VITE_ASSIST_ANSWERABILITY=true VITE_PUBLIC_SITE=true VITE_MAP_BOOTSTRAP=true VITE_DIRECT_SPANS=true npm --prefix apps/web run build
```

4. 「まちの動き」を開き、「マルート前と地下道南口を比較」で2地点を表示する。昨日の実測がある状態で「この2か所の差が一番小さかったのは昨日の何時台？」と入力する。判定と集計が成功すると、差が最小の時刻、件数、比較範囲、グラフまたは表が表示される。2地点の地図は変わらない。
5. ブラウザーの開発者ツールで `POST /conversation` の応答を見る。`answerability` は元の判定のまま。`clarify` と `reasoning` のどちらでも、生成に成功したら、`generation.plan` で集計方法・短い説明文・初期表示・件数条件を確認できる。上の例の集計方法は `min_gap`。追加分析の枠切れは `generation.error` が `limit`、プロバイダーの失敗や不正な形式は `unavailable`。認証ヘッダーや入力内容の共有は避ける。

初期画面から「仕事帰りの人が多そうな時間帯」も試す。`peak` なら、時刻の明示がない場合は仮に17〜20時台とし、地点未選択なら表示日の対象時間がすべてそろった観測地点の合計を時刻ごとに比較する。帰宅目的の識別はできない。通常の条件確認でモデルも `clarify` を返すか生成に失敗したら、従来の選択欄を残す。

停止するときは `unset ASSIST_RESPONSES_ENABLED` で会話 API を再配備し、Web は `VITE_ASSIST_RESPONSES_ENABLED` を外して再配備する。9問目も止める場合は Web の `VITE_ASSIST_ANSWERABILITY` を外して再配備する。API を旧バージョンに戻す場合は先に Web を戻す。

## 追加分析で扱う内容

試験版 C は Decisions に従来の3項目を渡す。Responses には選択中の地点名・対象日・時間・属性と、直前に成功した地点別の時間分析の種類・条件を追加する。旧 Web は3項目のまま。Responses は `store: false`、`reasoning.effort: none` で構造化した結果を返す。モデルは集計方法と読み方の説明、グラフか表かを決める。[端末の集計](../../../apps/web/src/conversation/assist-compute.ts)で質問・表示中の条件・取得済みの地点を照合し、必要な日の実測を取得して数値と結論を作る。観測値をプロンプトに追加しない。入力文はそのまま送るため個人情報や秘密を含めない。

- 2地点の通過数の差が最小・最大の時間帯、1〜2地点のピーク、1地点の最少時刻を調べる。期間は最大7日。
- 地域別の地点順位、件数条件に合う地点一覧、前週の同じ曜日・同じ時間帯からの増加件数を調べる。基準日は1日。
- 取れない条件は聞き返すか、データの限界を説明する。欠測をゼロ扱いせず除外し、同率の場合は注記する。表示後にグラフと表を切り替えられる。

通常日の1送信は個人枠を1回消費する。Decisions と別に、Responses は日本時間で全員合計1日100回の試験上限を既存のテーブルに設ける。呼び出し前に確保し、失敗も含む。全体の制限15秒のうち後段は最大8秒、自動再試行は行わない。

## 何を測るか

[合成24問](answerability.jsonl)は4分類各6問。分類の期待値は今回の仮説で、一般利用時の発生比率を表さない。端末側で使う基準日は2026年12月26日、実測日は12月1〜25日の設定。home は地点未選択で12月25日11時台、pair は同日5〜23時台のマルート前と地下道南口の比較。全地点の順位は現在の表示時間を使う。観測値は描画用の合成値で、採点には使わない。

1. offline と live の両方で、Chromium から試験設定の AssistPanel に1問ずつ入力する。C のリクエスト発生時は固定応答で反映を保留し、送信までの挙動を調べる。送られなかった質問は B で送信形式を照合する。ブラウザーの通信先はモック。
2. offline は9設問の組み立て、4分類の処理、拒否すべき応答を検査する。モデル正答率は空欄。実データの取得、クラウドの呼び出し、デプロイは行わない。
3. live は Decisions の9問目だけを評価し、Responses API は呼ばない。試験設定の C が送らなかった9問も含めて、同じ入力形式で全24問を各1回送る。これにより9問目単体の4分類と、C の実際の分岐を通る入力に限定した4分類を分けて採点する。8項目との組み合わせはアクション候補の記録に留める。画面でのタスク完遂率や8問版とのモデル比較、複数回の安定性は測らない。

[変更前後の比較](check-gate.mjs) はオフライン専用。従来の C と試験設定の C を同じ Chromium で動かし、24問と[調整用18問](gate-control.jsonl)、[固定した確認用16問](gate-heldout.jsonl)を別集計する。後者2組では端末の即時反映可否だけを採点する。正解ラベルは入力や返信に使わない。調整後に開いた16問での取りこぼしは再調整せず残す。

同じスクリプトで、追加分析6問について模擬応答から合成の実測データを集計し、画面表示と地図の維持を検証する。表示切替、全件展開、クリア、利用枠切れ、取得失敗も確認する。これはモデルの正答率に含めない。

参考として既存 B の最終100問から、操作記号と故障注入がなく、想定リクエストが最大1回の56問を C にも入れる。地図がすぐ変わった場合だけ既存の期待値と照合する。確認後の成功率はこの比較に含めない。

## 実行

[準備手順](README.md)の Node 22 以降・Chromium・Stickler 1.1.0 を使い、リポジトリのルートで実行する。出力先は新規ディレクトリを指定する。

```sh
npm ci
npm --prefix apps/web ci
npm --prefix tools/loop ci
# インストール済みの Chromium を使うときは、次の行の代わりに PLAYWRIGHT_CHROMIUM_EXECUTABLE を設定
tools/loop/node_modules/.bin/playwright install chromium
python3 -m venv .artifacts/answerability-venv
export STICKLER_PYTHON="$PWD/.artifacts/answerability-venv/bin/python"
"$STICKLER_PYTHON" -m pip install -r tools/stickler/requirements.txt
npm run build
node tools/conversation-eval/assist-b/check-gate.mjs .artifacts/gate.json
node tools/conversation-eval/assist-b/check-answerability.mjs offline .artifacts/nine-offline
```

SageMaker での実測は東京の専用 CONVERSATION_PROFILE、OPENAI_SECRET_ARN、承認済みの EVAL_MAX_JPY（総額）、DECIDE_MAX_JPY（9問をまとめた1回の上限）が設定済みの場合のみ行う。設定値は共有しない。24回分の残額を事前確認する。初回エラーで停止し、自動再試行しない。既に実測済みの分を重ねて送らない。

```sh
node tools/conversation-eval/assist-b/check-answerability.mjs live .artifacts/nine-live
```

共有対象は `.artifacts/nine-live/share.json` のみ。採点だけが失敗した場合は `"$STICKLER_PYTHON" tools/conversation-eval/assist-b/score_answerability.py .artifacts/nine-live` で再採点する。

## 数字の読み方

- share.json の gate は試験設定の C の分岐。比較用 gate.json は before と after を併記する。decisions はリクエスト発生、localMap は端末による地図更新、localHold は端末で保留。unexpectedLocalMap は direct 以外で地図を反映した ID、reasoningMissed は追加分析の候補のうち9問目に届かない ID。
- modelScores は live のみ。all24 と reachedByC の initial が9問目の正答数、total が母数。confusion は期待値と出力の対応。Stickler の完全一致で採点する。既存の v3 意図分類とは分類軸が異なる。
- llmCandidatesInC は旧来の reasoning のみを数える指標で、clarify を含む実際の Responses 呼び出し数とは異なる。対象は9問目に届き、追加分析候補と判定した ID。missedReasoningInC は入口での見落としと判定後の見落としの合計。withSecretMs は Secrets Manager を含む処理時間。1周の小規模な検査なので精度や遅延の一般化はしない。
