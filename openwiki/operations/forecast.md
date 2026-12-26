---
type: guide
title: 予測する｜翌日予測の発行と配信
description: 予測の生成、台帳の保存、配信版の検証を時刻順に追う。
tags: [kanburi, forecast]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-26T22:46:12.754Z
sources:
  - id: openwiki-source-41126fa7788d8d101553dd66
    resource: repo://docs/adr/0008-aws-hackathon.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-123fffa88a5d2be51503e418
    resource: repo://src/api/daily-archive.ts
  - id: openwiki-source-42fd9fefd4e11bf02ffcc682
    resource: repo://tests/daily-archive.test.ts
  - id: openwiki-source-313554c720a148c127a176d9
    resource: repo://tools/daily_lambda/app.py
  - id: openwiki-source-a133b289327804488ba02a40
    resource: repo://tools/daily_lambda/daily.yaml
generated: { by: "codex", at: "2026-12-26T22:46:12.754Z" }
---

# 予測する｜翌日予測の発行と配信

## いつ更新されるか

Chronos-3 Small が過去28日間の人流から翌日24時間を予測する。翌日版の入力は前日21時時点で固定する。

日本時間21時10分に翌日版を発行し、22時10分に未発行分を再試行する。翌朝1時10分・3時10分・8時10分は実測との照合、12時10分は午後版の発行を担う。

配信用Lambdaは毎朝8時40分に台帳を検証し、実績と発行済み予測を配信ZIPに反映する。

## 台帳と画面が食い違うとき

まず `tools/daily_lambda/app.py` の保存処理を確認する。smokeでは保存せず、通常は変更があるときだけ日本時間の日付を再確認し、取得時のETagを条件にS3へ書き込む。

次に `src/api/daily-archive.ts` の結合処理を調べる。既発行の予測が消失・変化した場合や前日の実測がない場合はエラーになる。

回帰テストでは `tests/daily-archive.test.ts` で実測ゼロと欠測を区別し、予測の改変も確認する。

## 関連ページ

- [勘ぶり。の開発ガイド](../quickstart.md)
- [見る｜地図のデータ版と配信経路](../architecture/map.md)
