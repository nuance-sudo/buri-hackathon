# ADR 0004 分析 API と S3 配信スナップショット

> 2026-12-11 [ADR 0008](0008-aws-hackathon.md) で更新。現行 API 契約と版付き S3 配信は維持します。2026-12-15 に [Web Functions の比較](../web-functions.md) を終え、東京のプレビューでは API Gateway と通常の Lambda の継続を決めました。

2026-12-06 採用。合成データを使う最小垂直スライスに適用します。 [Issue #9](https://github.com/nuance-sudo/buri-hackathon/issues/9) · [API 契約](../api-contract.md) · [ADR 0003](0003-data-contract-and-local-adapter.md)

## 決定

- HTTP API とローカルサーバーは同じ TypeScript ルーターを使い、未知・重複パラメーターは 400 にします。データと出典の型を既存 Repository から引き継ぎ、ヘルスチェックにも検証済みの版を表示します。
- Fabric と DuckDB の出力境界は Parquet です。配信時に契約済みの 12 テーブルを決定的な JSON に書き出し、行数・SHA-256・スキーマ版を記載したマニフェストを作ります。Emulator 1.0.1046 の Node.js 20 Lambda はネイティブ DuckDB 拡張を実行できないため、配信 Reader は JSON を検証してメモリ上で検索します。Lambda は単一 CJS ファイルで、ランタイムの S3 SDK を使います。
- 各公開版のオブジェクトを S3 に置いてから `snapshots/current.json` を更新します。Lambda は毎回ポインタを読み、全件検証後にキャッシュを切り替えます。Lambda の再配備なしで版切替・ロールバックができます。版内のオブジェクトは固定します。
- CDK は非公開・S3 管理暗号化・バージョニング有効のバケット、読み取り権限付き Node.js 20 Lambda、HTTP API v2 を定義します。Stage 2 は `BootstraplessSynthesizer` と S3 の ZIP アセットを使います。標準の CDK 配備は `Code.fromAsset` を使います。
- Stage 1 では合成 Parquet → ローカル API → React 一覧を外部通信なしで検証します。一覧は地点、座標精度、通過数、品質、出典を表示します。地図と時間スライダーは #10 で実装します。 [PULSE #10](https://github.com/nuance-sudo/buri-hackathon/issues/10)

## Stage 3 への引き継ぎ

- AWS 集計結果からのエクスポート、公開の認証・権限、版更新手順、実データ量での Lambda のメモリ・応答時間を確認します。
- 実 AWS の CDK 配備、S3 IAM、CORS、API 認証、アクセスログ、コストを確認します。Node.js 20 は AWS で非推奨になっているため、Stage 3 で対応ランタイムを選び直し、同じ API と S3 切替を再検証します。 [実環境統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14) · [AWS Lambda のランタイムポリシー](https://docs.aws.amazon.com/lambda/latest/dg/runtime-support-policy.html)
