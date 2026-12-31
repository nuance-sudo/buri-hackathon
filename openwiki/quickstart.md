---
type: 開発ガイド
title: 勘ぶり。の開発クイックスタート
description: 富山市の人流を可視化・予測する「勘ぶり。」をローカルで起動し、変更に合う検証を選ぶための入口。変更対象から設計・データ・運用の参照先を引ける。
tags: [quickstart, development, validation, kanburi]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-31T01:09:35.706Z
sources:
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-99de51df25f29bfc72caf823
    resource: repo://apps/web/package.json
  - id: openwiki-source-0be16772e5c56299dcb77ab3
    resource: repo://apps/web/scripts/voice.py
  - id: openwiki-source-fe14394d35b9f3f19607b332
    resource: repo://docs/loop-harness.md
  - id: openwiki-source-012f2c78e3b1446dfc35803f
    resource: repo://Makefile
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-d9835837b714c55d58b0f6a3
    resource: repo://tools/openwiki/README.md
generated: { by: "openwiki/0.11.0", at: "2026-12-31T01:09:35.706Z" }
---

「勘ぶり。」は富山市の AI カメラによる人流集計と路面電車の予定ダイヤを使い、街の一日を 3D 地図で見たり、翌日の人通りを予測したり、普段の言葉で日付・時間帯・地点を指定して比較したりできる Web アプリです。歩行者の動きは集計値からのシミュレーションで、個人の移動経路は追跡しません。

## 作業を始める

[AGENTS.md](../AGENTS.md) に沿って、まず [README](../README.md) で企画と非目標を、[ADR 0008](../docs/adr/0008-aws-hackathon.md) で現行の設計方針と未確認事項を確認します。前回の経緯が必要なら [HANDOFF.md](../HANDOFF.md) を参照します。対象 Issue の本文・コメント・依存タスクを読み、受入条件と検証方法を対応づけてから変更に入ります。

OpenWiki は必要になったときに引く索引で、起動前の必読資料ではありません。下の表から変更に関係するページだけを参照し、判断の根拠はソースとテストで確認してください。生成ページの更新は [OpenWiki 更新ガイド](../tools/openwiki/README.md) を参照してください。

## ローカルで動かす

[README の起動手順](../README.md#ローカルで試す)に沿って、Linux または macOS に Node.js 24、Python 3.12（venv・pip）、npm、GNU Make を用意します。ルートの `package.json` が宣言する Node.js の下限は 22 ですが、[検証ハーネスの手順](../docs/loop-harness.md#stage-1-を手元で再現する)では 22.12 以降または 24 を使います。

リポジトリのルートで `make setup` を実行します。[Makefile](../Makefile#L1-L14) は既定で `python3` を使用し、Python 仮想環境とルート・検証ハーネス・Web の npm 依存関係を準備します。`PLAYWRIGHT_CHROMIUM_EXECUTABLE` が空なら Playwright の Chromium も導入します。

- **富山データで画面を触る**：`npm run preview:toyama` を実行し、会話地図は `http://127.0.0.1:4174/`、入力サポートは `http://127.0.0.1:4174/?assist=1` を開きます。通常のローカル起動では会話判定に固定応答を使い、外部モデルを呼びません。予測を表示する場合は、[発行済みデータを `--forecast-root` で指定](../docs/loop-harness.md#人流と路面電車の地図で予測を見る)します。
- **合成 fixture を手で確認する**：`make seed`、`make up` の順で実行し、`http://127.0.0.1:4173` を開きます。これはハーネス専用画面で、富山データのプレビューとは別です。`make verify` は合成データを使う自動検証で、事前の `make seed` や `make up` は不要です。地図のブラウザーテストでは時刻・カメラ・画面サイズを固定し、外部タイルを使いません。

Web の `prebuild` は音声認識用アセットを準備する公開ビルド向けの処理です。`VITE_PUBLIC_SITE=true` でない場合はアセットを取得せずに終了するため、通常のローカル起動の前に `voice:prepare` を実行する必要はありません。

## 変更を検証する

| コマンド | 用途 |
| --- | --- |
| `make up` / `make down` | ローカルサービスの起動・停止。 |
| `make seed` / `make reset` | 固定 fixture の投入・ローカル検証状態のリセット。 |
| `make verify` | クラウド認証なしで pytest・Vitest・Playwright と React 一覧のビルドを実行。 |
| `make logs` / `make verify-check-failure` | 直近のログを確認。後者は意図的な失敗を使い、終了コード・ログ・画像・トレースの保存を検証。 |
| `npm run typecheck` / `npm run build` / `npm test` | [ルート](../package.json#L8-L11)の TypeScript 型検査・ビルド・Vitest を個別に実行。 |
| `npm --prefix apps/web run typecheck` / `npm --prefix apps/web run build` | [Web パッケージ](../apps/web/package.json#L5-L10)の型検査・Vite ビルドを個別に実行。 |
| `make setup-emulator` / `make verify-emulator` / `make logs-emulator` | AWS 連携を Linux 上の Stage 2 で検証。Emulator 本体は別途準備し、実行ファイルは `AWS_EMULATOR_BIN` または `PATH` で指定。 |

会話の変更では、意図判定・条件抽出の方式比較は [Stickler による v3 評価](../docs/stickler.md) を標準とし、`npm run conversation:eval -- --extraction` で自動採点します。会話地図の一般操作は `npm run conversation:scenarios -- --family generated --trials 1` で固定発話と画面操作を確認し、判定・抽出の評価とは分けます。

AWS 連携の変更は合成 fixture の Stage 1 から Emulator の Stage 2 へ進みます。実 AWS の限定検証（Stage 3）では接続先と認証を明示的に切り替え、会場端末での展示確認（Stage 4）とは分けます。新規有料リソースの作成には事前承認が必要です。詳しくは[開発と検証の手引き](operations/local-and-aws-validation.md)を参照してください。

## 変更内容から参照先を選ぶ

| 変更するもの | 参照先 |
| --- | --- |
| Web・API・バッチ・ストレージのどこに処理を置くか | [システム構成と実行時の責務](architecture/system-overview.md) |
| 地図の初期読み込み、API、レイヤーやクライアントキャッシュ | [地図データの配信と Web クライアント](workflows/map-data-delivery.md) |
| 入力サポート、意図判定、会話からの地図操作や分析 | [会話リクエスト](workflows/conversation-request.md) |
| データ契約、来歴、公開版の整合性 | [版付きデータとスナップショット](concepts/versioned-data-contract.md) |
| カメラ・GTFS・気象・空間特徴量などの入力 | [外部データと静的特徴量](integrations/data-sources-and-static-features.md) |
| 日次・当日予測の発行、実測との照合、公開 | [予測の発行と配信](workflows/forecast-publication.md) |
| Grok Bot のイベント候補の受付、重複整理、地図用 JSON の公開 | [イベント候補の受付・集約・地図公開](workflows/event-intake-and-publication.md) |
| 分析データの構築、検証、現行版の切り替え | [分析データの更新](workflows/analytics-refresh.md) |
| CDK、認証、AWS の配備・運用制約 | [AWS 配備と運用ガードレール](operations/aws-deployment-and-guardrails.md) |
| 変更に合うテスト、fixture、Emulator・実 AWS での確認 | [開発と検証の手引き](operations/local-and-aws-validation.md) |
