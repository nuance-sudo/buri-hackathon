---
name: toyama-decision-test
description: 「勘ぶり。」の会話地図で OpenAI Decisions、Bedrock、モデルを呼ばない比較の回帰テストを実行するときに使う。固定質問の一括検証と個別の再現に対応。画面の使いやすさを評価するペルソナテストは別。
---

# 会話の判定とモデル呼び出しをテストする

対象は `nuance-sudo/buri-hackathon`。この Studio では `~/buri-hackathon`。指定された版のリポジトリルートで実行する。版の指定がなければ origin/main を取得し、最新の main を対象にする。スキルがホームにもある場合、対象の版に同梱されたスクリプトを優先する。未マージの変更を試す場合は該当ブランチの worktree を使い、作業中のブランチを切り替えない。

## 実行

対象版にスキルがない場合は runner に読み込んだスキルの `scripts/run.mjs` の絶対パスを使う。#121 の変更が入っていない版では新しい比較のケースが失敗する。

指定なしなら固定応答で全ケースを実行する。Node.js 22 または 24、ルート、`apps/web`、`tools/loop` の npm 依存と Chromium が必要。足りない場所で `npm ci` を実行する。既存 Chromium を使う場合は `PLAYWRIGHT_CHROMIUM_EXECUTABLE` を設定する。この Studio で `~/buri-hackathon/.artifacts/issue-32/chromium-runtime/chromium` が実行可能なら優先する。なければ `tools/loop/node_modules/.bin/playwright install chromium` を使う。

```sh
runner=.agents/skills/toyama-decision-test/scripts/run.mjs
npm run build && VITE_TEAM_PREVIEW=false VITE_API_ORIGIN='' npm --prefix apps/web run build && node "$runner"
```

`--list` で質問と期待値を表示。絞り込むときは `--case model` のように指定する。各ケースは独立して開始し、ケース内の質問は順番に送る。

| ケース | 確認すること |
| --- | --- |
| model | マルート前17時の前週比 → 増減率 → 5％の試食数 → 14時のグラフ。入力中と送信時に各1回判定し、分析は送信時の rate と share だけ |
| saturday | 土曜17時 → 先週の土曜日 → 比較。駅周辺と時間帯を保ち、日付間の差を出す |
| week | 日付と場所で終日集計し、翌週と比べる |
| forecast | 発行済み予測、実測、差、予測未発行。合成データでは実測未到着も確認 |
| weekday | 駅構内・南の平日5日間の平均と続けて「平日平均」 |

後半4ケースは入力中も送信時も会話 API を呼ばない。質問と条件は [cases.mjs](scripts/cases.mjs) にまとめている。

## 実接続

ユーザーが実接続を指定した場合にだけ以下を使う。対象環境と送信内容、費用・回数の承認範囲を確認する。承認済みの範囲は再確認不要。固定質問、クリア後の同じシナリオの質問履歴と確定条件が送信される。試験期限や枠をリセットしない。実接続の失敗を自動再試行しない。

- **実モデルと合成データ**　上記でビルド後に `node "$runner" --live`。東京の専用 `CONVERSATION_PROFILE`、承認された `OPENAI_SECRET_ARN` を使う。既定の AWS プロファイルは使えない。既存の liveModels を利用し、1回の起動で Decisions 最大8回、Bedrock 最大3回。標準は Nova Lite。試験対象のコードをローカルで実行する。
- **実モデルと実データ**　`npm run build` 後に `node "$runner" --team`。チーム配信済み画面を検証する。未配信の PR の結果と混同しない。承認済みの東京のプレビューの WebOrigin、ApiEndpoint、ConversationOrigin をそれぞれ `TOYAMA_WEB_ORIGIN`、`VITE_API_ORIGIN`、`VITE_CONVERSATION_ORIGIN` に設定する。通常は表示されたブラウザで Cognito にログイン。画面なしでは環境に設定済みの専用試験利用者 `TOYAMA_TEST_USERNAME` と `TOYAMA_TEST_PASSWORD` を使用できる。秘密をチャットやログに出さない。利用者の自動作成や配備は行わない。会話 POST は最大8回、送信4回に対し Bedrock は最大4回の可能性がある。登録済み実測日と発行済み予測で再集計する。

両モードとも正常時は全件で Decisions 8回、Bedrock 2回を期待する。後半4ケースだけの実行ではモデルの接続確認にはならない。実環境の設定は対象リポジトリの `docs/conversation.md` を参照する。

## 判定と報告

実行ごとに `.artifacts/conversation/decision/<モード>-*/result.json` を保存する。終了コード、モード、対象の版、通過数、未実行、POST数、モデル別回数を報告する。固定応答でのモデル呼び出しは0回。チーム版の回数は応答から確認できた数で、失敗時の請求回数は不明。

失敗時は最初のケースID、質問、入力中か送信時か、HTTP状態、候補 view、APIの choice、照合後の route、実際の操作を記す。choice と route の違いは合格時も報告する。baseline はデータの版と欠測、answer は表示値、unexpected-post は不要な通信や履歴を調べる。410 は期限・利用枠を確認して止める。チーム版の記録を公開 PR に貼らない。worktree 整理前に必要な記録をメイン側の walkthrough に保存する。
