---
type: 運用プレイブック
title: ローカルから AWS までの検証
description: 変更に応じて、合成 fixture の単体・ブラウザー試験、会話モデル評価、CDK、AWS Emulator、承認済みの実環境確認を選ぶ。CI が実行する範囲と、失敗時に残す証跡を示す。
tags: [validation, testing, aws, cdk, fixtures, operations]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-31T01:09:35.706Z
sources:
  - id: openwiki-source-a463bc763f869e846b9d2b1c
    resource: repo://.github/workflows/loop.yml
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-ea8783dba8b7494736162cf4
    resource: repo://apps/event-mcp/package.json
  - id: openwiki-source-39cce699ebcc511e33f6a942
    resource: repo://apps/event-mcp/test.mjs
  - id: openwiki-source-5eee8e0ffb29a2b18edb9bef
    resource: repo://docs/adr/0004-analytics-api-and-s3-snapshot.md
  - id: openwiki-source-ee712802970cba4b94a244d6
    resource: repo://docs/adr/0010-event-intake.md
  - id: openwiki-source-f455c440679b7d6f85734399
    resource: repo://docs/aws-emulator-spike.md
  - id: openwiki-source-73b4b0feb32c6963eb40ed23
    resource: repo://docs/conversation.md
  - id: openwiki-source-fe14394d35b9f3f19607b332
    resource: repo://docs/loop-harness.md
  - id: openwiki-source-b0068dd1928baea3283ed98e
    resource: repo://infra/cdk/event-mcp.test.ts
  - id: openwiki-source-b48edf4818e55bc487875efe
    resource: repo://infra/cdk/package.json
  - id: openwiki-source-23fa351a806eb07e035f6192
    resource: repo://infra/cdk/preview.test.ts
  - id: openwiki-source-012f2c78e3b1446dfc35803f
    resource: repo://Makefile
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-a75da64fa1b25b75222b499d
    resource: repo://tests/conversation-scenarios.test.ts
  - id: openwiki-source-68b63c5870ed22de0a9d4d95
    resource: repo://tests/fabric-parity.test.ts
  - id: openwiki-source-3dcde6ea9dad579aad770b22
    resource: repo://tools/aws-emulator/event_areas.py
  - id: openwiki-source-2ba29c0d797b12f422728dc8
    resource: repo://tools/aws-emulator/event_mcp.py
  - id: openwiki-source-270d00922e2877ae00eb29da
    resource: repo://tools/aws-emulator/event-map.cjs
  - id: openwiki-source-58353966fa6ec8cab0d5292e
    resource: repo://tools/aws-emulator/run.py
  - id: openwiki-source-b8edd8db456105bb4fbad4a6
    resource: repo://tools/aws-emulator/smoke.py
  - id: openwiki-source-ed467d3af2f580d448707716
    resource: repo://tools/conversation-eval/assist-b/README.md
  - id: openwiki-source-c1212b0cdb2665cdf74b9a22
    resource: repo://tools/loop/ci.py
  - id: openwiki-source-d05a26fea1c3ad84074f6eed
    resource: repo://tools/loop/run.py
  - id: openwiki-source-9d2899a2ba2648353b16b41a
    resource: repo://tools/loop/tests/test_ci.py
  - id: openwiki-source-0bd9e8949aa0e50fb7554782
    resource: repo://tools/loop/voice-smoke.mjs
generated: { by: "openwiki/0.11.0", at: "2026-12-31T01:09:35.706Z" }
---

# ローカルから AWS までの検証

受入条件を決め、まず変更箇所に対応する最小限の試験を選ぶ。ローカルの通常ループはクラウド認証を必要としない。失敗時は終了コード・ログ・再現手順を残し、修正後に同じ検証を再実行する。[クイックスタート](../quickstart.md)も参照。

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
  Stage3 --> Venue{"会場端末の確認が必要で承認済みか"}
  Venue -- "はい" --> Stage4["Stage 4: 会場端末で展示を確認"]
  Venue -- "いいえ" --> Evidence
  Stage4 --> Evidence
```

AWS 連携の変更では Stage 1、Stage 2 の順に確認し、実 AWS と会場端末は通常のローカル・CI ループとは別枠で扱う（[開発手順](../../AGENTS.md#L58-L78)、[段階別の受入計画](../../docs/loop-harness.md#L3-L36)）。

## Stage 1: 合成 fixture で再現する

`make setup` は Python 仮想環境とハッシュ固定の依存、ルート・ループ・Web の npm 依存、必要に応じて Chromium を準備する。手動の fixture サービスは `make seed`、`make up`、`make down`、`make reset` で操作する。一方、`make verify` は手動起動と独立しており、事前の `make seed` や `make up` は不要（[Makefile](../../Makefile#L1-L17)、[ローカル手順](../../docs/loop-harness.md#L38-L61)）。

`make verify` は一時 fixture を作り、pytest、ループとルート契約の Vitest、実装・テスト・Web の型検査、ルートと Web のビルド、Parquet fixture 生成を実行する。ローカル分析 API と Playwright に進む条件は `build`・`web-build`・`fixture-build` がすべて成功すること。分析 API と Web は同じ loopback origin で配信し、会話の判定は固定応答にする。地図 E2E は時刻・カメラ・ビューポートを固定し、外部タイルに依存しない。合成 fixture は実データと分離する（[ランナー](../../tools/loop/run.py#L110-L201)、[fixture の制約](../../AGENTS.md#L73-L78)）。

### 変更に対応する試験を選ぶ

ルートの `npm run typecheck`、`npm run build`、`npm test` は型検査、TypeScript コンパイル、Vitest の一括実行。狭い変更は `npx vitest run tests/fabric-parity.test.ts` のように対象ファイルを指定して始める。`dist/` を使うスクリプトは先に `npm run build` する（[ルートのスクリプト](../../package.json#L8-L35)）。

- **fixture と Fabric の契約**: `tests/fabric-parity.test.ts` で決定的なローカル fixture と Fabric export を突き合わせる。正常時の JSON report と終了コード 0、値・スキーマ・ガバナンスのドリフト検出、変更 snapshot での CLI 終了コード 1 を確認する（[parity テスト](../../tests/fabric-parity.test.ts#L17-L184)）。
- **地図/Web、予測、分析**: 対応する `tests/map-*.test.ts`、`tests/*-web.test.ts`、`tests/forecast-*.test.ts`、`tests/analytics-*.test.ts` などを選ぶ。生成物・配信・ブラウザーの連携まで変わるなら `make verify` へ進む。[分析更新](../workflows/analytics-refresh.md)、[予測公開](../workflows/forecast-publication.md)、[地図データ配信](../workflows/map-data-delivery.md)も参照。

### CI が選ぶ範囲と失敗証跡

[Loop Engineering](../../.github/workflows/loop.yml#L1-L65) は Draft PR のジョブをスキップする。PR ではマージ結果をベースと比較し、改名は削除と追加として扱う。ベースが第 1 親と一致しなければ、範囲を絞らず `full` にする（[選択ロジック](../../tools/loop/ci.py#L22-L69)）。

| モード | 選ばれる変更・イベント | 実行内容 |
| --- | --- | --- |
| `docs` | `README.md`・`AGENTS.md`・`HANDOFF.md` と `docs/` の対象文書・画像だけ | `git diff --check` のみ。依存のセットアップや試験は行わない |
| `pr` | 単体テスト、Stickler、既知の領域、選択可能な個別 E2E など | `make verify`。Playwright は `@smoke` に該当領域・変更 E2E ファイル名を追加 |
| `all` | 共通コードなど未分類のパス、選択名の形式に合わない E2E、`main` への push | `make verify`、Playwright 全件 |
| `full` | ワークフロー・`Makefile`・テスト以外のループハーネス、`fixture.e2e.mjs`・`vertical-slice.e2e.mjs` の変更、差分なし・ベース不一致、手動起動 | 全件の `make verify` が成功した後、`make verify-check-failure` |

`pr` の追加は和集合。会話は `conversation`、予測は `forecast`・`monthly`・`conversation.e2e`、TRAM は `tram-layer`・`pulse-map`、PULSE は地図や比較など関連スイートを含む。主要な経路や誤更新防止に必要な試験に `@smoke` を付ける。手元でも `LOOP_E2E_GREP=@smoke make verify` や `LOOP_E2E_GREP='@smoke|conversation' make verify` でブラウザーだけを絞れる。未指定は全件で、故障検知プローブはこの指定を無視する（[領域マッピング](../../tools/loop/ci.py#L8-L49)、[選択テスト](../../tools/loop/tests/test_ci.py#L4-L25)、[ランナー](../../tools/loop/run.py#L158-L207)）。

`make verify-check-failure` は他の検証がすべて成功し、意図した Playwright の失敗 1 件だけで非ゼロ終了になったことを確認する。終了コード・失敗ログ・失敗画像・trace・成功した垂直スライスの画像が揃わなければプローブ自体も失敗する。各実行の `.artifacts/loop/` に `exit-codes.json`、ステップ別ログ、取得できたブラウザー報告・画像・trace が残る。ブラウザー起動前の失敗では画像や trace は期待しない。`make logs` で直近のログを確認する。CI は `docs` 以外で失敗時も取得済みの成果物を `loop-evidence` として 7 日間保存する（[故障検知とログ](../../tools/loop/run.py#L193-L236)、[成果物設定](../../.github/workflows/loop.yml#L48-L65)）。

## 会話・音声: 評価と操作試験を分ける

| 変更 | 選ぶ検証 |
| --- | --- |
| 発話の言い換え、意図判定・条件抽出 | 評価データに追加し、`npm run conversation:eval -- --extraction` で採点。方式比較では調整 50 問で閾値を固定し、最終 100 問では再調整しない。`kanburi-ja-2` / `kanburi-ja-3` は画面操作のケースとは別に扱う |
| 計算・状態遷移・採点ロジック | 単体テスト。たとえば `tests/conversation-scenarios.test.ts` は actor に示す目的・可視操作、表示・意思決定・地図条件・次の送信の採点、環境障害・未訪問・失敗の区別を確認する |
| 画面・通信・複数操作 | `npm run conversation:scenarios -- --family generated --trials 1` で固定発話・画面操作を確認。`regression` は試食・下見の旧ケース再現用 |
| 実マイクや実端末での使い勝手 | 手動で確認。ペルソナ評価はユーザーから依頼された場合だけで、通常の画面変更・PR・CI には含めない |

[開発手順](../../AGENTS.md#L36-L49)、[シナリオ採点の単体テスト](../../tests/conversation-scenarios.test.ts#L10-L73)、[会話リクエスト](../workflows/conversation-request.md)を参照。模擬と実測、一次判定とタスク成功は分けて報告する。B 方式は公開画面の C 方式とは別の過去比較用で、固定応答の合格数は実モデル精度を示さない。実測は承認済み予算のある専用環境で調整用から始め、モデル判定と UI への再生結果を分けて読む（[B 方式の評価手順](../../tools/conversation-eval/assist-b/README.md#L1-L58)）。

音声 smoke は標準 CI とは別に、音声有効のビルド後に実行する（[準備手順](../../docs/conversation.md#L257-L266)）。

```sh
npm --prefix apps/web run voice:prepare
npm --prefix apps/web run build
npm run build
node tools/loop/voice-smoke.mjs
```

疑似マイクと固定応答の SDK で実際の capture worklet・Worker・UI を通し、開始前のモデル取得なし、下書きと確定、取消、マイク拒否、POST なしを確認する。実マイク・実モデルの認識精度は保証しない（[音声 smoke](../../tools/loop/voice-smoke.mjs#L1-L78)）。

## CDK と MCP のローカル検証

CDK を変えたら、生成テンプレートの契約を対象テストで確認し、synth と実際の配備を区別する。`make setup-emulator` で CDK の依存を用意した後、たとえば次を実行する。synth のスクリプトは lookup・notice・version report を無効にする（[CDK スクリプト](../../infra/cdk/package.json#L1-L15)）。

```sh
(cd infra/cdk && npm run build && node --test dist/preview.test.js dist/event-mcp.test.js)
(cd infra/cdk && npm run build && npm run synth)
```

- **Preview**: チーム用 API の全 route の Cognito JWT と `synthetic-v1` に限る S3 読み取り、実測プレビューの選択 archive 限定 IAM と全 route の JWT を確認する。`dailyBucket` は指定時だけ別ロールの refresh と schedule を追加する。公開版は API Gateway ではなくメール検証付き Cognito と `ApplicationManaged` Web Function を確認する。認証付き実測プレビューが `eventBucket` を明示した場合のみ、JWT 付き `GET /event-areas` と派生 JSON の読み取りを追加し、生データは読ませない（[Preview テスト](../../infra/cdk/preview.test.ts#L25-L283)）。
- **イベント MCP**: CDK のテストは独立した Web Function、バージョン付きコード、秘密値ではなく ARN を渡す構成、非公開の保存先と追記に限定した IAM を確認する。地図向け処理はオプトインで、2 種の収集 prefix の通知だけで起動することも確認する（[MCP の CDK テスト](../../infra/cdk/event-mcp.test.ts#L12-L124)）。
- **MCP sandbox**: `npm --prefix apps/event-mcp ci` の後に `npm --prefix apps/event-mcp test` を実行する。合成入力を使うループバック HTTP のテストに加え、`pretest` でビルドした stdio sandbox が AWS なしでメモリに保存し、同じ入力を重複扱いすることを確認する。実配備用 ZIP の試験とは別で、通常 CI の `make verify` には含まれない（[MCP スクリプト](../../apps/event-mcp/package.json#L5-L11)、[MCP テスト](../../apps/event-mcp/test.mjs#L8-L25)、[stdio smoke](../../apps/event-mcp/test.mjs#L146-L159)）。

## Stage 2: AWS Emulator

AWS 統合の変更は Linux で、公式 Emulator 本体を `AWS_EMULATOR_BIN` または `PATH` で指定し、次を実行する（[導入手順](../../docs/aws-emulator-spike.md)、[Makefile](../../Makefile#L19-L31)）。

```sh
make setup-emulator
make verify-emulator
make logs-emulator
```

親の `AWS_*` や proxy 設定を Emulator に渡さない。標準ハーネスは子プロセスから Emulator/CDK の環境変数も除外し、空の AWS config/credentials、metadata 無効化、専用 `HOME` と一時領域を使う。認証を有効にして `127.0.0.1` にのみ bind し、起動通知の HTTPS endpoint と今回の CA による health check を確認する。AWS チェックはその回専用の署名キーと CA を使い、`https://127.0.0.1:<port>` 以外を拒否して STS のアカウント `000000000000` を確認する（[起動と環境の分離](../../tools/aws-emulator/run.py#L20-L60)、[HTTPS health](../../tools/aws-emulator/run.py#L101-L173)、[SDK の接続制約](../../tools/aws-emulator/smoke.py#L16-L81)）。

標準の `make verify-emulator` は合成 v1/v2 の fixture と snapshot、Lambda bundle、CDK build/synth、分析 API の配備・未投入 503・版切替、Web revision/local S3、collector の bundle と分析の synth/build/compare を確認する。失敗しても `.artifacts/emulator/` に個別ログと `exit-codes.json` を保持する。`null` は未実行。Emulator ログ中の run 固有 access key ID はマスクする（[Stage 2 ランナー](../../tools/aws-emulator/run.py#L164-L288)、[手順と検証範囲](../../docs/loop-harness.md#L155-L168)）。

### イベント経路は別起動で確認する

通常 CI や `make verify-emulator` の成功を、次の 2 試験の代わりにしない。どちらも一時 Emulator を認証付きでループバックに起動し、実 AWS の資格情報ではなく、その回のキーと CA で検証する。

- **MCP の ZIP → Secrets Manager → S3**: `npm --prefix apps/event-mcp run build` の後、ルートから `tools/aws-emulator/.venv/bin/python tools/aws-emulator/event_mcp.py` を実行する。ZIP の `/mcp` に合成の入力を 2 回送り、`saved` → `duplicate` と `events/test/raw/grok-web/` に 1 オブジェクトだけ保存されることを確認する（[MCP Emulator 試験](../../tools/aws-emulator/event_mcp.py#L16-L77)）。
- **S3 通知 → Lambda → 認証付き実測プレビュー**: `npm run events:lambda` で集計 bundle を作り、[イベント地図試験](../../tools/aws-emulator/event_areas.py#L22-L103) に Emulator バイナリと `grok-web`・`grok-x` の試験用 receipt を 1 件ずつ渡す。この再現試験は両 receipt の候補計 36 件から 27 件のイベントを期待するため、任意の入力を試す汎用コマンドではない。合成 fixture と実データは分け、非公開の再現用入力・画像は共有しない。S3 と通知処理は Emulator、地図はローカル Vite と Chromium。Cognito/API Gateway の認証情報と人流などの応答は fixture であり、実 AWS の認証試験ではない。派生 JSON の反映、再取得、503 後の前回表示の保持を確認する。起動は親の `AWS_*`・proxy 設定を除いた環境で行い、標準ランナーと同じ成果物一式が出るとはみなさない（[地図のブラウザー試験](../../tools/aws-emulator/event-map.cjs#L1-L122)、[再現条件](../../docs/adr/0010-event-intake.md#L34-L45)）。公開フィードの配布とは別経路である（[イベント取込と公開](../workflows/event-intake-and-publication.md)）。

## Stage 3・4: 承認済みの実環境確認と完了報告

Stage 3 は承認範囲と予算を確認し、実 AWS の接続先・アカウント・リージョン・認証を明示して切り替える。新規の有料リソースは事前承認後にだけ作成する。実 Athena と DuckDB の結果、PR 用合成版と展示版の分離、認証/CORS、S3 IAM、応答時間、メモリ、アクセスログ、コスト、旧版への切戻しを確認し、一時環境を撤収する。Stage 2 の専用資格情報や一時環境は流用しない（[受入計画](../../docs/loop-harness.md#L29-L36)、[分析配信の ADR](../../docs/adr/0004-analytics-api-and-s3-snapshot.md#L15-L18)、[AWS 配備とガードレール](aws-deployment-and-guardrails.md)）。

Stage 4 が必要な展示変更は、承認済みの別枠で会場端末を使い、実際の操作と表示を確認する。PR や作業報告には、受入条件ごとの変更箇所と実行コマンド、成功・失敗、未検証の項目と理由を記す。失敗のログ・終了コードを残し、画面の受入条件にはスクリーンショットを添える（[展示の受入計画](../../docs/loop-harness.md#L29-L36)、[PR の完了条件](../../AGENTS.md#L79-L85)）。
