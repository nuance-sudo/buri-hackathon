---
type: guide
title: 尋ねる｜地図条件と会話の引き継ぎ
description: 入力中と送信時の違い、選択的Decisionsと6経路の判断を調べる。
tags: [kanburi, conversation]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-26T22:46:12.754Z
sources:
  - id: openwiki-source-8827474cc3fce2aeb95d4265
    resource: repo://docs/conversation-routing.md
  - id: openwiki-source-89cc40bab39d0e6758b06c8f
    resource: repo://src/conversation/dispatch.ts
generated: { by: "codex", at: "2026-12-26T22:46:12.754Z" }
---

# 尋ねる｜地図条件と会話の引き継ぎ

## APIを呼ばない場面

地図操作の候補表示や情報不足の確認は端末で処理する。地図データの取得は別に行うため、分析APIへの通信だけでは会話判定の実行を確認できない。

公開版では選択的Decisionsが既定で有効。チーム版と通常のローカル画面では使わない。語句選択は直近最大3件、別経路のdispatchは最大8操作を参照する。

## 送信後の6経路

executeは端末処理を継続し、restoreは同じデータ版の項目を復元する。reuseは条件が整合する実測2日を引き継ぐ。

interpretは履歴の添字から端末が条件を再構成する。analyzeは比較の背景などを分析し、clarifyは未指定の変更内容を聞き返して地図を維持する。

## 比較が成立しないとき

複数地点の `compareWith` では履歴の添字を重複させず、実測の単一地点どうしで日付・年代・指標・時間範囲を合わせる。検査箇所は `src/conversation/dispatch.ts`。

「マルート前 → 富山駅北口 → 比較 → 前日は？」と順に操作し、各ターンで地点、日付、比較対象を記録すると、判定と画面反映のどちらで条件が消えたかを追いやすい。

## 関連ページ

- [見る｜地図のデータ版と配信経路](map.md)
- [会話の評価｜条件抽出と複数ターン](../testing/evaluation.md)
