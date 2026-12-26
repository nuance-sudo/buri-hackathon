# 勘ぶり。の入力支援で回答可能性を判定する

PR #170 を取り込んだ `1bc01653fff28a74e75decfaa673246cdb24843c` 用の小規模な検証。Web の既定動作は維持する。検証時だけ C の即時反映条件を絞り、回答可否を追加で尋ねる。

[会話 API](../../../src/conversation/assist-b.ts) はリクエストに `answerability: true` があるとき、既存の8問に独立した9問目 `answerability` を加える。判定が必要な入力は9問をまとめて1回で送る。入力文、現在のカードと複数日かどうかだけを送り、ID・期待値・根拠・観測値・履歴を送らない。確信度での判定や後段 LLM の呼び出しは含めない。

| 9問目の選択肢 | 想定する処理 |
|---|---|
| direct | 既存の集計と UI で応答できる。地図更新前に従来の検証が必要 |
| clarify | 地点や時間帯などを利用者に確認する |
| reasoning | データはあるが追加集計や考察が必要。後段の候補として記録する |
| unsupported | データの範囲を説明する。例は売上や実人数 |

入力途中なら保留。direct と既存の要確認判定が衝突したら確認に回す。9問目の欠落・未知値は無効として停止する。

## 検証用の C

Web ビルド時に `VITE_ASSIST_ANSWERABILITY=true` を指定して「C · 併用」を選択する。実際の通信には対応版の会話 API と既存の AI 利用設定が必要。B と通常ビルドの C は8問のまま。サーバーは8問と9問の両形式に対応する。依頼した形式と異なる応答は採用しない。

1. 日付と時刻が明確な2地点比較や、表示中の2地点を維持する「前日と比較」は端末で処理する。
2. 日時の不正や入力途中の文を保留する。売上・入店など、延べ通過数から答えられないと分かる依頼では範囲を説明する。
3. 時間帯が曖昧な語句、2地点の差を使う時刻探索、複数日を通したピーク、前週比較などを追加で Decisions に渡す。端末で時間の指定漏れや追加集計の必要性を検出したときは direct が返っても地図に反映しない。「退勤後」では時刻選択で復帰できる。
4. 追加分析が必要なときは説明を表示して既存の地図を保つ。LLM 接続は今回の対象外。9問目の単独採点は端末側の判定より前のモデル出力を使う。

## 何を測るか

[合成24問](answerability.jsonl)は4分類各6問。分類の期待値は今回の仮説で、一般利用時の発生比率を表さない。端末側で使う基準日は2026年12月26日、実測日は12月1〜25日の設定。home は地点未選択で12月25日11時台、pair は同日5〜23時台のマルート前と地下道南口の比較。全地点の順位は現在の表示時間を使う。観測値は描画用の合成値で、採点には使わない。

1. offline と live の両方で、Chromium から試験設定の AssistPanel に1問ずつ入力する。C のリクエスト発生時は固定応答で反映を保留し、送信までの挙動を調べる。送られなかった質問は B で送信形式を照合する。ブラウザーの通信先はモック。
2. offline は9設問の組み立て、4分類の処理、拒否すべき応答を検査する。モデル正答率は空欄。実データの取得、クラウドの呼び出し、デプロイは行わない。
3. live は 試験設定の C が送らなかった9問も含めて、同じ入力形式で全24問を各1回送る。これにより9問目単体の4分類と、C の実際の分岐を通る入力に限定した4分類を分けて採点する。8項目との組み合わせはアクション候補の記録に留める。画面でのタスク完遂率や8問版とのモデル比較、複数回の安定性は測らない。

[変更前後の比較](check-gate.mjs) はオフライン専用。従来の C と試験設定の C を同じ Chromium で動かし、24問と[調整用18問](gate-control.jsonl)、[固定した確認用16問](gate-heldout.jsonl)を別集計する。後者2組では端末の即時反映可否だけを採点する。正解ラベルは入力や返信に使わない。調整後に開いた16問での取りこぼしは再調整せず残す。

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
- llmCandidatesInC は9問目に届き、追加分析候補と判定した ID。missedReasoningInC は入口での見落としと判定後の見落としの合計。withSecretMs は Secrets Manager を含む処理時間。1周の小規模な検査なので精度や遅延の一般化はしない。
