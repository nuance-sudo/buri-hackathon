# 意図判定と条件抽出を Stickler で採点する

複数ターンの条件引き継ぎと会話完遂率は[専用の100会話](../tools/conversation-eval/dialogue/README.md)で別に採点する。
`kanburi-ja-3` の調整50問と最終100問を共通の問題にする。評価用 Python はアプリに含めない。一般操作のシナリオ、Ergo、旧版の再現は[従来の手順](conversation-eval.md)を使う。

## 初回の準備とオフライン検証

リポジトリのルートで Node の依存関係を準備済みの状態から実行する。Python 3.12 を使用する。

```sh
python3 -m venv .artifacts/stickler-venv
export STICKLER_PYTHON="$PWD/.artifacts/stickler-venv/bin/python"
"$STICKLER_PYTHON" -m pip install -r tools/stickler/requirements.txt
"$STICKLER_PYTHON" -m unittest discover -s tools/stickler
npm run conversation:eval -- --extraction
npm run conversation:eval -- --extraction --split holdout
```

新しいシェルでは export を再実行する。未指定時は python3 を使う。依存不足ならモデル呼び出し前に停止する。上記は固定応答で採点経路を確認するコマンド。モデル精度として報告しない。実測は[既存の承認、予算、設定固定の手順](conversation-extraction.md)に従う。採点コードも固定対象に含めるため、変更前の承認ファイルは流用できない。

## イベント質問と既存の入力サポートの境界

[イベント質問の試験](adr/0011-event-inquiry.md)は従来の抽出器 A/B とは別に測る。上の仮想環境を有効にし、リポジトリのルートで実行する。

```sh
node tools/stickler/event-inquiry.mjs calibration
node tools/stickler/event-inquiry.mjs holdout
node tools/stickler/event-inquiry.mjs challenge
```

各コマンドの末尾に依存関係を準備した変更前のリポジトリのパスを渡すと、同じ質問・合成イベントに対する二つの版を比較できる。出力先は実行時に表示する。予測は質問文を含まない JSONL で、`stickler.json` に分類別の件数、誤分類 ID、変更前後の差を残す。

- `calibration` は v3 の調整50問と、検索・要因探索・曖昧・通常の各5問。ここで分岐条件を固定する。
- `holdout` は v3 の最終100問。v3 の一般質問は通常経路だけを許可する。既存の理由説明（`explain.result`）は通常経路または要因探索を許可し、変更は `changes` で別途確認する。どちらのセットも許可外の経路で失敗する。
- `challenge` は未使用の言い回し各3問。探索用なので誤分類も記録し、件数で終了コードを変えない。

これは `eventIntent` の最初の振り分けを Stickler の ExactComparator で採点する。v3 の意図ラベルとイベントの振り分け先は別の分類体系なので、通常の `--intent` の正答率とは合算しない。`ambiguous` は判定対象に選んだことを表す。モデルの選択結果や、日付・地点の抽出、タスク完遂はこの点数に含まれない。

## 結果の読み方

実行時に表示されたディレクトリの `stickler.json` を読む。`mode` と `stage` を明記し、方式別に次を報告する。

- `initial / total` は一次 Intent 正解率。未回答も分母に含める。`confusion` は正解から予測への件数。
- `task / total` は最終意図と回答全体の一致率。聞き返しが正解のときは回答のみを照合する。Stickler ExactComparator で型、配列順、未指定と null を区別する。従来の score.ts と件数が異なると失敗する。
- `categories` は分野別の内訳。`conditions` は正解または出力に存在する地図条件ごとの一致数。`errors` は失敗 ID と不一致項目。操作や根拠区間の詳細は従来の summary.json に残す。
- `confidence` は一次 Intent の確信度がある回答数、AUROC、Brier、ECE。Stickler の二値正誤用指標を使う。計算できない指標は null。選択肢全体の確率分布は推定しない。
- `cuts` は確信度が閾値を**超える**場合の採用数、うち誤り数と正解率、残りの保留数。同値・欠測は保留。一次 Intent 単独の試算で、矛盾や他項目も見る実際の再判定回数は summary.json で確認する。閾値候補の比較は調整用のみ。最終評価は事前に決めた1点だけ使う。

## 保存済みの結果や別の方式を比較する

```sh
npm run conversation:stickler -- .artifacts/conversation/eval/run-XXXXXX
npm run conversation:stickler -- --intent calibration .artifacts/predictions.jsonl 0.8
```

1行目は同じ版の manifest.json、results.jsonl、summary.json から stickler.json を再生成する。AWS 接続は不要。元の実行時と同じコミットで行う。予算切れ、分割や ID の不一致、欠落・重複は失敗にする。

2行目は分類器だけを比較する。入力例は以下の1行。各方式について対象の全 ID を1回ずつ入れる。失敗時は first を null にする。確信度がなければ confidence を省く。正解や質問文を入力に含めない。

```json
{"arm":"rules","id":"cal-cic-1","first":"read.value","confidence":0.87}
```

例の ID は calibration 用。調整後は calibration を holdout に変更し、最終100問のファイルと固定した閾値を渡す。出力は入力名の末尾に .stickler.json を付けたファイル。mode は import、task は未測定の null。模擬と実測は別ファイルで管理し、モデル名・版と実行条件も記録する。
