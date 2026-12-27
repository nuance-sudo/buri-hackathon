---
type: 運用プレイブック
title: 開発・検証プレイブック
description: 変更の種類から Stage 1〜4 の検証、対象を絞った TypeScript テスト、AWS Emulator、実 AWS の制御された確認へ進むためのコマンドと判断基準。決定的 fixture と失敗証跡を維持し、未実行の結果を成功として扱わない。
tags: [validation, testing, aws, cdk, fixtures, operations]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T00:06:47.290Z
sources:
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-5eee8e0ffb29a2b18edb9bef
    resource: repo://docs/adr/0004-analytics-api-and-s3-snapshot.md
  - id: openwiki-source-f455c440679b7d6f85734399
    resource: repo://docs/aws-emulator-spike.md
  - id: openwiki-source-fe14394d35b9f3f19607b332
    resource: repo://docs/loop-harness.md
  - id: openwiki-source-b48edf4818e55bc487875efe
    resource: repo://infra/cdk/package.json
  - id: openwiki-source-23fa351a806eb07e035f6192
    resource: repo://infra/cdk/preview.test.ts
  - id: openwiki-source-012f2c78e3b1446dfc35803f
    resource: repo://Makefile
  - id: openwiki-source-a75da64fa1b25b75222b499d
    resource: repo://tests/conversation-scenarios.test.ts
  - id: openwiki-source-68b63c5870ed22de0a9d4d95
    resource: repo://tests/fabric-parity.test.ts
  - id: openwiki-source-58353966fa6ec8cab0d5292e
    resource: repo://tools/aws-emulator/run.py
  - id: openwiki-source-d05a26fea1c3ad84074f6eed
    resource: repo://tools/loop/run.py
generated: { by: "openwiki/0.11.0", at: "2026-12-27T00:06:47.290Z" }
---

# 開発・検証プレイブック

このページは、変更に必要な最小限の検証を選び、必要に応じて段階を上げるための手順である。ローカルの通常ループはクラウド認証を必要としない。実行していないコマンドを成功として記録してはならず、失敗時は終了コード、ログ、再現手順を残して同じ検証を再実行する（[AGENTS.md](../../AGENTS.md#L1-L12)）。機能別の受入条件は、[分析更新](../workflows/analytics-refresh.md)、[会話リクエスト](../workflows/conversation-request.md)、[予測公開](../workflows/forecast-publication.md)、[地図データ配信](../workflows/map-data-delivery.md) も参照する。

## 検証段階

```mermaid
flowchart TD
  Change["変更と受入条件"] --> Target["対象を絞ったテストとビルド"]
  Target --> Stage1["Stage 1: 決定的な合成 fixture のローカル検証"]
  Stage1 --> AwsChange{"AWS 連携を変更したか"}
  AwsChange -- "はい" --> Stage2["Stage 2: AWS Emulator"]
  AwsChange -- "いいえ" --> Evidence["終了コードと成果物を記録"]
  Stage2 --> RealAws{"実 AWS の確認を明示的に承認したか"}
  RealAws -- "はい" --> Stage3["Stage 3: 実 AWS 接続先と認証を明示"]
  RealAws -- "いいえ" --> Evidence
  Stage3 --> Venue{"会場端末の操作確認が必要か"}
  Venue -- "はい" --> Stage4["Stage 4: 会場端末で展示を確認"]
  Venue -- "いいえ" --> Evidence
  Stage4 --> Evidence
```

この図は、変更の性質に応じて検証を段階的に拡張し、各段階の証跡を残す流れを示す。

- **Stage 1** は合成 fixture を使う高速なローカルループであり、CI でも実行する。fixture は決定的に保ち、実データのサンプルとは分離する。地図 E2E では時刻、カメラ、ビューポートを固定し、外部タイルに依存しない（[AGENTS.md](../../AGENTS.md#L65-L78)）。
- **Stage 2** は AWS Emulator を一時起動して、AWS 統合、CDK synth、デプロイ後の API・Web・分析を検証する段階である。
- **Stage 3** は実 AWS の接続先と認証を明示的に切り替える統合確認である。新規の有料リソースは事前承認なしに作成しない。
- **Stage 4** は会場端末で展示の操作と表示を確認する段階である（[AGENTS.md](../../AGENTS.md#L58-L63)）。

## まず選ぶローカル検証

依存関係を準備するには `make setup` を使う。これは Python 仮想環境、ハッシュ固定 Python 依存、ルート・ループ・Web の npm 依存、必要なら Chromium を用意する。日常の fixture サービスは以下で操作する。

```sh
make seed
make up
make down
make reset
make verify
make logs
```

`make verify` は Stage 1 の包括的な確認である。毎回すべてを走らせる代わりに、まず変更箇所に対応するテストとビルドを選び、統合リスクまたは受入条件があるときに実行する。ループハーネスは一時 fixture、同一 loopback origin のサービス、テスト用環境変数を作り、pytest、Vitest、型検査、TypeScript ビルド、Web の型検査・ビルド、fixture 生成、ローカル分析 API と Playwright を実行する。ビルドまたは fixture 生成が失敗した場合は、API/Playwright をスキップする（[tools/loop/run.py](../../tools/loop/run.py#L124-L193)）。

意図的な失敗の検知経路も定期的に確認する。

```sh
make verify-check-failure
```

このコマンドは Playwright の意図的失敗を期待し、失敗ログ、スクリーンショット、トレース、終了コードが揃わなければ失敗する。通常の失敗でも `.artifacts/loop` の各ステップのログと `exit-codes.json` を消さず、`make logs` で直近の証跡を確認する（[tools/loop/run.py](../../tools/loop/run.py#L195-L239)）。

## 変更別の TypeScript 検証

ルートの `npm run typecheck`、`npm run build`、`npm test` は、それぞれ型検査、TypeScript コンパイル、Vitest 一括実行である。Vitest の対象は `tests/**/*.test.ts` であるため、狭い変更では次のように対象ファイルを直接指定してから、必要なら一括実行へ広げる。

```sh
npm run typecheck
npm run build
npx vitest run tests/fabric-parity.test.ts
npx vitest run tests/conversation-scenarios.test.ts
npm test
```

- **fixture と Fabric の契約**を変えたときは `tests/fabric-parity.test.ts` を選ぶ。決定的に構築したローカル fixture と Fabric export を比較し、正常時の JSON report と終了コード 0、データ値・スキーマ・ガバナンスのドリフト検出、変更 snapshot の CLI 終了コード 1 を検証する（[tests/fabric-parity.test.ts](../../tests/fabric-parity.test.ts#L17-L74), [tests/fabric-parity.test.ts](../../tests/fabric-parity.test.ts#L76-L184)）。
- **会話地図の操作・評価ロジック**を変えたときは `tests/conversation-scenarios.test.ts` を選ぶ。actor に現在の目的と可視操作だけを渡し、表示・意思決定・地図条件・次の送信を別々に採点する。また、環境障害、未訪問、失敗を区別して集計する（[tests/conversation-scenarios.test.ts](../../tests/conversation-scenarios.test.ts#L10-L73)）。一般操作の固定発話・画面操作は `npm run conversation:scenarios -- --family generated --trials 1`、抽出評価は `npm run conversation:eval -- --extraction` を使う（[AGENTS.md](../../AGENTS.md#L34-L42)）。
- **地図/Web**の変更は、対応する `tests/map-*.test.ts` または `tests/*-web.test.ts` を先に選び、UI・ローカル API・ブラウザまで影響する場合は `make verify` に進む。固定時刻・固定カメラ・固定画面サイズという Stage 1 の決定性を崩さない。
- **予測・分析**の変更は、影響する `tests/forecast-*.test.ts`、`tests/analytics-*.test.ts`、または日次・入力・API の対象テストを選ぶ。生成物、API 契約、配信を一緒に変える場合は fixture 生成と Web/API を含む Stage 1 を実行する。
- **CDK 定義**の変更は対象の `infra/cdk/*.test.ts` と synth を選ぶ。たとえば preview のテストは、全 API route の JWT 認可、synthetic version に限る S3 読み取り、observed-data archive の限定 IAM、指定時だけ追加する日次 refresh/schedule をテンプレートから検証する（[infra/cdk/preview.test.ts](../../infra/cdk/preview.test.ts#L25-L114), [infra/cdk/preview.test.ts](../../infra/cdk/preview.test.ts#L117-L201)）。通常の synth は次で実行し、外部 lookup・notice・version report を抑止する。

```sh
(cd infra/cdk && npm run build && npm run synth)
```

`package.json` のスクリプトには、fixture 構築、parity CLI、分析 build/run、地図 Web build、会話の scenario/eval、Lambda bundle、snapshot export が定義されている。コードを先に `npm run build` して `dist/` を必要とするスクリプトを実行する（[package.json](../../package.json#L8-L38)）。CDK の `synth` は `cdk synth --no-lookups --no-notices --no-version-reporting` として定義される（[infra/cdk/package.json](../../infra/cdk/package.json#L1-L15)）。

## Stage 2: AWS Emulator

AWS 統合を変えた場合にのみ、Emulator 用依存を用意して検証する。

```sh
make setup-emulator
make verify-emulator
make logs-emulator
```

`make setup-emulator` は Emulator 用 Python 環境、ルート npm、CDK npm 依存を準備する。Emulator 本体は別途必要で、`AWS_EMULATOR_BIN` または `PATH` で指定できる（[Makefile](../../Makefile#L17-L31), [tools/aws-emulator/run.py](../../tools/aws-emulator/run.py#L150-L163)）。

資格情報の安全境界を崩してはならない。ハーネスは子プロセスから親の `AWS_*`、Emulator/CDK 関連変数、proxy 関連変数を除外し、空の AWS config/credentials、metadata 無効化、専用 `HOME`/一時ディレクトリを設定する。Emulator の各 AWS チェックでは今回専用の署名キーを使い、STS が `000000000000` を返すことを確認する。接続先は検証 CA を使う `https://127.0.0.1:<port>` 以外を拒否する。ハーネスも Emulator を `127.0.0.1` にのみ bind し、起動通知の HTTPS endpoint が同じ loopback host であること、今回生成した CA による health check が成功することを確認する（[tools/aws-emulator/run.py](../../tools/aws-emulator/run.py#L20-L23), [tools/aws-emulator/run.py](../../tools/aws-emulator/run.py#L43-L60), [tools/aws-emulator/run.py](../../tools/aws-emulator/run.py#L101-L145), [docs/aws-emulator-spike.md](../../docs/aws-emulator-spike.md#L33-L45)）。

この検証は build、v1/v2 fixture・snapshot、Lambda bundle、CDK build/synth、未投入 API、version 切替、Web revision/local S3、collector/analytics synth/build/compare を順に実行する。各ステップは個別ログと終了コードに記録され、失敗しても run ディレクトリを保持する。監査ログ内の run 固有 access key ID は記録前に redact する（[tools/aws-emulator/run.py](../../tools/aws-emulator/run.py#L24-L28), [tools/aws-emulator/run.py](../../tools/aws-emulator/run.py#L164-L250), [tools/aws-emulator/run.py](../../tools/aws-emulator/run.py#L253-L288)）。

## 実 AWS と完了報告

Stage 3 は、実 AWS の接続先・アカウント・リージョン・認証を明示した承認済みの作業として行う。承認範囲と予算を確認し、実 Athena と DuckDB の結果、PR 用合成版と展示版の分離、認証/CORS、応答時間、メモリ、ログ、旧版への切戻しを確認して一時環境を撤収する。実 AWS の CDK 配備では S3 IAM、API 認証、アクセスログ、コストも確認する。Stage 2 の loopback 専用資格情報・一時環境を実 AWS に流用しない。Stage 4 が必要な展示変更は、会場端末で操作と表示を確認するまで完了にしない（[docs/loop-harness.md](../../docs/loop-harness.md#L12-L20), [docs/adr/0004-analytics-api-and-s3-snapshot.md](../../docs/adr/0004-analytics-api-and-s3-snapshot.md#L15-L18)）。

PR または作業報告には、受入条件ごとの変更箇所と検証結果、実際に実行したコマンド、成功・失敗、未検証項目と理由を記す。失敗の調査に必要な終了コードとログを保持し、画面受入条件にはスクリーンショットを添える（[AGENTS.md](../../AGENTS.md#L79-L88)）。
