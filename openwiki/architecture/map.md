---
type: guide
title: 見る｜地図のデータ版と配信経路
description: 地図を開くときのAPIとバージョン不一致を切り分ける。
tags: [kanburi, map]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-26T22:46:12.754Z
sources:
  - id: openwiki-source-e1b1de3961387edf4239fed0
    resource: repo://apps/web/src/conversation/snapshot.ts
  - id: openwiki-source-41126fa7788d8d101553dd66
    resource: repo://docs/adr/0008-aws-hackathon.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
generated: { by: "codex", at: "2026-12-26T22:46:12.754Z" }
---

# 見る｜地図のデータ版と配信経路

## 表示の意味

人通りは時間ごとの通過数、市電は39電停の予定発車数を表示する。市電の位置を確認するときは予定ダイヤに基づく点に注意する。

## データの流れ

過年度の集計はS3・Glue・Athenaを使う。実測地図のリクエストでは、分析APIが固定版と日次版を読み、DuckDBでParquetを検索する。

会話地図の `openSnapshot` は `VITE_MAP_BOOTSTRAP=true` なら `map-bootstrap`、通常は `locations` から地点と基準版を受け取る。地点09・17・20のいずれかが欠けると初期化を止める。

## 読み込みに失敗したら

後続の `fetchVersion` は基準版と異なる応答を拒否する。チーム版以外で版のない `forecast` だけはローカル予測用の例外になる。

ブラウザの通信記録で最初の地点応答と、失敗したリクエストの版を照合する。版が一致して予測だけが古い場合は日次台帳の発行時刻と配信時刻を分けて調べる。

## 関連ページ

- [予測する｜翌日予測の発行と配信](../operations/forecast.md)
- [尋ねる｜地図条件と会話の引き継ぎ](conversation.md)
