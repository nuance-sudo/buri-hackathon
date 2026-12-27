# 勘ぶり。 B方式の安定性を測る

公開画面の入力サポートは従来の C 方式に統一した。B 方式の毎回判定は過去の結果を比較するための評価環境だけで使う。

通常のブラウザー利用枠とは別に、SageMaker からアプリと同じ chooseLayout と createDirectDecider を呼ぶ。評価中に公開環境への配備やアクセスは行わない。固定応答での動作確認と実モデル判定は分けて集計する。

| 区分 | 操作ケース | モデル対象 | 1周の送信数 | 3周の送信数 |
|---|---:|---:|---:|---:|
| tune 調整用 | 20 | 18 | 18 | 54 |
| final 本評価 | 100 | 82 | 94 | 282 |

[合成ケース](cases.jsonl)の各行は、初期状態、操作、必須・許容の表示、期待する地図更新列、試験用の固定応答、モデルに渡せる入力を含む。T と B は別々に実行する。独立した旧 assist-v1 の質問は使わない。選択操作だけのケース、通信や応答を操作するケースは実測数に含めない。日付や地点などの複数ステップを含むため、送信数とケース数は異なる。

N は地点未指定、S はマルート前13時、P はマルート前と地下道南口の13時・20代。いずれも2026年6月13日が基準。D はマルート前の6月10日と12日の13時。→ は同じ欄の書き直し、⇒ は直前の処理後の追加入力。角括弧内の試験指示、期待値、地点の観測値、会話履歴は送信しない。B088 は意図を決めず確認を返す固定例、B089 は古い順位の応答を遅らせて新しいピークの判定と競合させる例。確信度の閾値を測る試験は含まない。

## SageMaker で準備

リポジトリのルートで Node 22 以降、Python 3.11 以降を使う。既存の Chromium を使う場合は PLAYWRIGHT_CHROMIUM_EXECUTABLE を設定してブラウザーのインストールを省く。既存の依存環境を使う場合も npm run build は実行する。

```sh
npm ci
npm --prefix apps/web ci
npm --prefix tools/loop ci
tools/loop/node_modules/.bin/playwright install chromium
python3 -m venv .artifacts/venv-b
.artifacts/venv-b/bin/python -m pip install -r tools/stickler/requirements.txt
export STICKLER_PYTHON="$PWD/.artifacts/venv-b/bin/python"
npm run build
mkdir -p .artifacts
node tools/conversation-eval/assist-b/run.mjs offline tune .artifacts/b-tune-check
node tools/conversation-eval/assist-b/run.mjs offline final .artifacts/b-final-check
```

出力先は毎回新しいディレクトリにする。offline は外部モデルを呼ばない。Stickler 1.1.0 とブラウザーの動作を確認する。固定応答の合格数はモデル精度を示さない。

## 実測は調整用から

東京の専用環境で CONVERSATION_PROFILE、OPENAI_SECRET_ARN、EVAL_MAX_JPY、DECIDE_MAX_JPY を設定する。既定プロファイルは使わない。前者の金額は今回の承認済み残額、後者は8問をまとめた1呼び出しの保守的な上限額。認証情報や設定値は履歴・共有ファイルに書かない。全件分を確保できない場合や承認枠が不明な場合は実行しない。

```sh
node tools/conversation-eval/assist-b/run.mjs live tune .artifacts/b-tune-live
```

まず .artifacts/b-tune-live/share.json のみを共有する。3回不一致のID、全回正解数、誤更新の有無を確認する。入力ごとに Secrets Manager を経由して Decisions に接続し、同じリクエストを3周する。キャッシュや自動再試行は使わない。初回の通信失敗・応答形式異常で停止する。予算の予約は試行ごとに行い、途中終了分は戻さない。完了済みの計測を再実行しない。

本評価は調整後の実装と評価セットを固定し、残額を更新してから別途実行する。上限は各プロセスで管理する。調整用の消費額は自動で引き継がれない。

```sh
node tools/conversation-eval/assist-b/run.mjs live final .artifacts/b-final-live
```

## 結果の読み方

- scriptedOnly は合成応答で全操作を実行した結果。directCard は主カードが一意なケースの最後のモデル判定を採点する。
- liveReplay は実モデルの応答を実際の AssistPanel に再生した結果。地図の反映先はテスト用の記録関数。入力列が想定から外れたときは別の応答を使い回さず steps で失敗にする。
- threeTrials.identical は3周とも全8項目の列が一致したケース数。allPassed は3周とも必要なUIと地図更新が正しかったケース数。同じ誤答の繰り返しは前者だけに含む。
- 操作中に検出した必須UIと地図更新列を照合し、途中の誤更新も wrongMap に数える。extraUI は必須・許容以外の表示を別集計し、合否に使わない。年代と性別は同じ欄なので両方を検出する。確認文の意味やすべての描画フレームは自動判定しない。
- deciderWithSecretMs は Secrets Manager を含む判定処理の中央値とP95。ブラウザーの時計は再生用に固定する。通信から地図描画までの実時間や画面のちらつきは別途実機で確認する。
- 共有物は各出力先の share.json のみ。ケースID、判定した選択肢、合成条件の更新列、エラー項目、集計値、版の照合用ハッシュを含む。manifest.json、calls.jsonl、observations.jsonl は手元で調査する。実測が完了し採点だけ失敗した場合は次のコマンドで再採点できる。

```sh
"$STICKLER_PYTHON" tools/conversation-eval/assist-b/score_b.py .artifacts/b-tune-live
```

## 保存済みの調整結果で端末処理・B・Cを比較

ビルド後に次のコマンドで実測18問を再生する。3周のモデル出力が完全に一致した場合だけ1周分を使う。追加の外部接続はない。requests は判定を利用するケースID。送った内容が元の実測と異なる場合は停止する。地図更新列と必須表示を照合し、余分な表示は合否に含めない。固定応答で使った問題を含むため、調整用の参考値として扱う。

```sh
node tools/conversation-eval/assist-b/compare.mjs .artifacts/b-tune-live/share.json
```
