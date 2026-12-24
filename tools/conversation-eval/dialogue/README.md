# 勘ぶり。複数ターン専用評価 kanburi-dialogue-ja-1

[単発評価](../../../docs/stickler.md)と分けて集計する。日本語の合成100会話で、各5〜10発話。各分野の先頭2会話を dev、残り8会話を holdout に固定する。過去の再現例も含む。実利用ログや外部の盲検試験ではない。

| 区分 | 会話 | 発話 | 手動操作 |
| --- | ---: | ---: | ---: |
| dev | 20 | 111 | 2 |
| holdout | 80 | 430 | 9 |

[会話原稿](cases.txt)は条件継続、日時比較、地点変更、訂正・否定・解除、理由分析、表示変更、過去参照、地図併用、確認と復帰、複合会話の10分野。調整中は dev だけを実行し、方式と基準を固定してから holdout を一度評価する。

## 実行

ルートで Node 依存を導入し、[Stickler の準備](../../../docs/stickler.md)を済ませる。

```sh
export STICKLER_PYTHON="$PWD/.artifacts/stickler-venv/bin/python"
node tools/conversation-eval/dialogue/run.mjs export
npm run build
node tools/conversation-eval/dialogue/run.mjs dev
# 最終評価時のみ
# node tools/conversation-eval/dialogue/run.mjs holdout
```

毎回表示されるディレクトリに manifest.json、入力専用の *.inputs.jsonl と正解付きの *.gold.jsonl を1会話1行で出力する。export は両区分と時刻別の合成件数 counts.jsonl を生成する。アプリは実行しない。基準日は2026年12月24日。地下道南口の18日と19日の合計だけ提示例に合わせ、時刻分布は合成した。

## 正解の読み方

1行1会話、縦棒でステップを分ける。各発話の前に「地点ID/日/時台/属性」を置く。日付は12月、時台の範囲は両端を含み、ハイフン単独は5〜23時台。属性省略は全体、2・3・4は20・30・40代、8・9は男性・女性、Fは予測。地点2つは絶対差。末尾の D18 は18日からの増減、E18 はその背景説明、HD8 は8時台からの増減、C はグラフ、T は表。疑問符で始まるラベルは確認理由を表し、地図を維持する。感嘆符で始まる入力は手動操作。

## 採点範囲

各会話を初期化し、入力だけを順に渡す。失敗後も実際の地図と履歴で固定の台本を続行する。ルール版のオフライン検証で、選択的 Decisions は無効、分析は固定応答。ブラウザ描画と外部APIは対象外。

predictions.jsonl はステップ順に id、before、actual、任意の risk を記録する。別方式の出力も同じ形式で用意し、同じディレクトリの正解と照合できる。

```sh
"$STICKLER_PYTHON" tools/stickler/dialogue.py 出力ディレクトリ dev
```

score.json の completed は手動操作を含む全ステップ一致、utterances_passed は発話成功、last_passed は最終ステップ一致。details に最初の失敗と差分を残す。wrong_map は直前とも正解とも違う更新、extra_ask は不要な確認、safe_ask は確認が必要な場面で聞き返して直前状態を維持した数。確認理由も完全一致に含む。flagged は難易度判定の印で、API利用数とは異なる。

通常の数値と地点差は選択条件から再集計し、グラフ・表は表示種別と代表値を検査する。日付比較はカードの両日値・符号付き差・増減率、背景説明はさらに断定を避ける定型表現を調べる。全系列や説明内容の妥当性は別途確認する。誤答時も集計を完了し、例外や行欠落では異常終了する。

## Decisions に処理を選ばせる実験

開発用20会話をルール版で再生し、その履歴を固定して次の処理を選ぶ。アプリには選択結果を反映しない。実行環境は上記と同じ。最終評価用80会話は使わない。

```sh
node tools/conversation-eval/dialogue/shadow.mjs
```

[候補判定](dispatch.mjs)は現行の difficulty に加え、過去参照、訂正、比較の省略、原因調査、情報不足の表現を拾う。候補外は execute とする。候補では通常操作 execute、過去の条件復元 restore、比較再利用 reuse、LLM 再解釈 interpret、分析エージェント analyze、利用者に確認 clarify から一つ選ばせる。execute は条件を訂正した上での通常操作も含む。実際に条件を修正できたかは別試験が必要。

[routes.json](routes.json) は手作業で指定した開発用の期待経路で、省略時は execute。操作の正解と経路の正解は独立している。[追加8問](probes.json) は指定ターンの直後から分岐する独立問題。各選択肢を含み、元の会話成績には合算しない。

routing-score.json には従来と提案の対象発話数、対象内のルール失敗数、各会話の初回失敗数、誤更新数、ルール成功数を保存する。baseline は全発話。現行の対象は difficulty が印を付けた発話であり、本番での呼び出し実績ではない。開発データと失敗例を見て設計した判定なので、未見性能は推定できない。

| 開発用の集計 | 発話 | 失敗 | 初回失敗 | 誤更新 | 成功 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 全発話 | 111 | 18 | 7 | 7 | 93 |
| 現行判定の対象 | 1 | 0 | 0 | 0 | 1 |
| 提案判定の対象 | 28 | 11 | 6 | 3 | 17 |

### 実モデルでの経路選択

[実測手順](../../../docs/conversation-extraction.md)に従う。東京の専用プロファイル CONVERSATION_PROFILE、OPENAI_SECRET_ARN、総額 EVAL_MAX_JPY、呼び出し単価の上限 DECIDE_MAX_JPY を環境に設定する。追加モデルは呼ばない。

```sh
node tools/conversation-eval/dialogue/shadow.mjs freeze
# 出力先の plan.json と requests.jsonl を確認し、承認された計画のパスを LOCK に設定する
node tools/conversation-eval/dialogue/shadow.mjs live "$LOCK"
```

送信対象は合成の入力・先行履歴・地図状態・設問と選択肢。正解や発話IDは送信しない。Decisions gpt-6-luna を候補ごとに1回、現構成で28＋8回。計画と照合し、予約額を calls.jsonl に記録する。最初の例外・不正選択で停止し、不完全な実測では精度を出さない。完了時のみ全発話、候補内、追加問題の経路正解数と不一致IDを別々に出す。全発話では常に execute でも89/111になるため、候補内の正解数を併記する。
