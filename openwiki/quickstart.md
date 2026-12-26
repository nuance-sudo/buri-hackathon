---
type: guide
title: 勘ぶり。の開発ガイド
description: 画面で起きたことから調査先を選び、合成データで再現する。
tags: [kanburi, quickstart]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-26T22:46:12.754Z
sources:
  - id: openwiki-source-41126fa7788d8d101553dd66
    resource: repo://docs/adr/0008-aws-hackathon.md
  - id: openwiki-source-fe14394d35b9f3f19607b332
    resource: repo://docs/loop-harness.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
generated: { by: "codex", at: "2026-12-26T22:46:12.754Z" }
---

# 勘ぶり。の開発ガイド

## どこから調べるか

勘ぶり。は富山市のカメラ27地点の通過数と市電ダイヤを扱う。地図の歩行者は通過数に基づくシミュレーションで、個人の移動経路は追跡しない。

| 気になること | 最初に確認する箇所 |
| --- | --- |
| 地点や時間を変えると読み込みに失敗する | [見る](architecture/map.md) のデータ版 |
| 翌日の予測が画面に出ない | [予測する](operations/forecast.md) の発行と配信 |
| 「前日は？」で条件が消える | [尋ねる](architecture/conversation.md) の履歴と経路 |
| 変更前後の回答を比較したい | [会話の評価](testing/evaluation.md) の問題セット |

## ローカルで再現する

リポジトリ直下で次の順に実行する。4173番は検証用画面で、分析APIとPULSEも起動するのは `make verify`。

~~~sh
make setup
make seed
make up
# http://127.0.0.1:4173 を開く
make verify
make logs
make down
~~~

公開版のReactビルドはAmplifyに手動で配備する。マージだけでは公開画面に反映されない。
