# 入力サポートの単発評価 assist-v1

対象は codex/input-assist の c1324a3b9980dd223601f03b595fa70306a71c05。アプリのソースと依存関係をこの版に固定する。ZIP から使う場合はこの版のリポジトリに tools/conversation-eval/assist-v1 を同じ位置で展開する。kanburi-ja-3 の分類器評価とは別の合成100問で、会話履歴は使わない。

## オフライン検証

Node 22 と Python 3.11 以降を用意し、リポジトリのルートで実行する。既存の Chromium を使う場合はインストールを省き、PLAYWRIGHT_CHROMIUM_EXECUTABLE に実行ファイルを指定する。

```sh
npm ci
npm --prefix apps/web ci
npm --prefix tools/loop ci
tools/loop/node_modules/.bin/playwright install chromium
python3 -m venv .venv
.venv/bin/python -m pip install -r tools/stickler/requirements.txt
export STICKLER_PYTHON=.venv/bin/python
npm run build
mkdir -p .artifacts
node tools/conversation-eval/assist-v1/check.mjs
node tools/conversation-eval/assist-v1/run.mjs offline .artifacts/assist-offline
```

check.mjs は固定応答で候補統合を検査する。実測には含めない。run.mjs は出力先の新規作成を要求する。offline はリクエストを組み立て、選択肢の件数・順序を含む本文のハッシュを照合する。B と C は未測定として保存する。

## 承認済みの実接続

東京の専用 CONVERSATION_PROFILE と OPENAI_SECRET_ARN、今回の承認済み残額 EVAL_MAX_JPY と1呼び出しの保守的な上限 DECIDE_MAX_JPY を環境に設定してから実行する。単価は3問をまとめた1回分。認証情報や設定値をコマンド履歴に残さない。

```sh
node tools/conversation-eval/assist-v1/run.mjs live .artifacts/assist-live
```

通常順100件、逆順100件を直列実行する。各設問の選択肢オブジェクトを反転し、設問順は維持する。履歴、属性、正解、観測値は送らない。最初のエラー、予算不足、200件到達で停止する。試行前に上限を予約し、失敗分も戻さない。自動再試行や再開はない。途中終了時は既に消費した枠を再利用しない。費用上限は請求実績と区別する。

## 読み方

- [cases.jsonl](cases.jsonl) の各配列の先頭が代表正解、全要素が許容正解。exact は一意、suggest は妥当な一候補で可、confirm は地点や属性などの確認が必要、reject は対象外。曖昧な場所の先頭には現行画面の順を参考にしたものがある。方言や相対位置の解釈は合成評価用の仮説。
- [panel.jsx](panel.jsx) は合成 fixture の初期状態から毎回実際の AssistPanel を描画する。A の選択中のタブと確定済み地点を優先し、空欄は先頭ボタンを順次選ぶ。C は B の同じ順序の応答をオフライン専用の replayHint に渡す。モデルが返しただけの無効な地点ボタンは採点しない。
- [score_assist.py](score_assist.py) は Stickler の same で代表正解と条件を照合する。accepted は先頭3項目の許容一致、covered は正解カードが初期選択か AI ボタンにあり、必要な地点が確定済みか有効な候補から順に選べる割合。未指定は空欄維持を許す。B の covered は返答自体の一致だけを表す。manual はタブとプルダウンの有効な選択肢まで含めた到達可能性。全操作の完遂率は測らない。
- system は covered に明示条件と確認・警告の一致を加える。usable は警告の出た入力をさらに除く。条件にない地図の初期時刻・日付は採点しない。pair は2地点を指定した比較で地点の順を問わない。invented は未指定の必要枠に地点を確定、または AI が具体的な候補を返す場合。汎用ボタンは含めず、extra では許容外のボタンが1つでもあれば数える。
- manifest.json は入力と送信本文・評価コードのハッシュ、実行環境、予算予約を記録する。calls.jsonl は全200枠の状態、panel.jsonl は画面観測、results.jsonl は100問の方式別判定、comparison.csv は横並び比較、summary.json は集計。null と空欄は未測定または分母なし。救済と悪化は A と C の両方がある問題だけを集計する。
- API 時間は SageMaker の fetch 開始から応答 JSON の読み取りまで。Secrets Manager は除外し、10秒のタイムアウトには含める。画面時間はローカルの入力イベントから2回目の描画フレームまで。C は記録済み結果の再生で、通信を含む所要時間は未測定。分位点は昇順の件数×割合を切り上げる。

061「マルート前と」で AI が有効な地点ボタンを出すと、返却フィールドが first でも空欄の比較相手への提案になる。この場合は誤補完に数える。063「総曲輪で一番」は地域を含む順位の確認が必要な入力と仮定した。B は言及地点と操作を採点し、A と C の順位画面は地域を選べないため、画面での成功には含めない。
