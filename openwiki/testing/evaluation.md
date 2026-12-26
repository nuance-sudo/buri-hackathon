---
type: guide
title: 会話の評価｜条件抽出と複数ターン
description: Sticklerの単発採点と地図操作のシナリオを目的別に選ぶ。
tags: [kanburi, evaluation]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-26T22:46:12.754Z
sources:
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-77fcaca9a0dcb9e6c7992218
    resource: repo://docs/stickler.md
  - id: openwiki-source-712adb3ce082714e32c57251
    resource: repo://tests/conversation-routing.test.ts
generated: { by: "codex", at: "2026-12-26T22:46:12.754Z" }
---

# 会話の評価｜条件抽出と複数ターン

## 単発の精度を比べる

条件抽出は `kanburi-ja-3` の調整50問で閾値を固定し、最終100問で比較する。最終問題で再調整しない。

Nodeの依存を準備してからPython 3.12で実行する。評価用Pythonはアプリに含めない。

~~~sh
python3 -m venv .artifacts/stickler-venv
export STICKLER_PYTHON="$PWD/.artifacts/stickler-venv/bin/python"
"$STICKLER_PYTHON" -m pip install -r tools/stickler/requirements.txt
"$STICKLER_PYTHON" -m unittest discover -s tools/stickler
npm run conversation:eval -- --extraction
npm run conversation:eval -- --extraction --split holdout
~~~

## 会話中に条件が消える場合

複数ターンの条件引き継ぎと完遂率は専用の100会話で測る。単発の正答率とは別に集計する。

地図の一般操作は `npm run conversation:scenarios -- --family generated --trials 1` で固定発話と画面を確認する。regressionは旧ケースの再現に使う。

再判定の境界は `tests/conversation-routing.test.ts` を参照する。プレビューや条件不足で再判定を呼ばず、終了時刻が不足したときは目的を保持して確認する挙動を検証している。

## 関連ページ

- [勘ぶり。の開発ガイド](../quickstart.md)
- [尋ねる｜地図条件と会話の引き継ぎ](../architecture/conversation.md)
