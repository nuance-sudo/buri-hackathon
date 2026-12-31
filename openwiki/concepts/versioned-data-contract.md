---
type: data contract
title: バージョン付きデータ、来歴、スナップショット完全性
description: 分析データの来歴・分類、manifest と pointer による固定版の読み取り、地図 ZIP の完全性を説明する。地図用イベント Feed の形式版が、分析スナップショットのデータ版と異なることを示す。
tags: [data-contract, provenance, snapshot, integrity, s3]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-31T01:09:35.706Z
sources:
  - id: openwiki-source-ef80b3a2b9b6b8507580c355
    resource: repo://apps/web/src/conversation/map-events.ts
  - id: openwiki-source-6ac787a60da2c00c69ce897e
    resource: repo://src/adapters/delivery-repository.ts
  - id: openwiki-source-efab783072f0988c0181dbb8
    resource: repo://src/adapters/delivery-snapshot.ts
  - id: openwiki-source-bc969257b9e52829b16b440c
    resource: repo://src/adapters/s3-snapshot.ts
  - id: openwiki-source-b9d8055988056c639c00dc24
    resource: repo://src/api/map-archive.ts
  - id: openwiki-source-f1c81177b63d66c40512ce21
    resource: repo://src/api/preview-events.ts
  - id: openwiki-source-4fcf23541faa5c4104d1000b
    resource: repo://src/api/router.ts
  - id: openwiki-source-fc1dbc20671c86f51c630895
    resource: repo://src/api/toyama-archive.ts
  - id: openwiki-source-b361cc3ab7bf77d9d61f0465
    resource: repo://src/contracts/forecast.ts
  - id: openwiki-source-9563a7efa7b093018a7d36e3
    resource: repo://src/contracts/models.ts
  - id: openwiki-source-4dab865e207ec80239fd4768
    resource: repo://src/contracts/schemas.ts
  - id: openwiki-source-65bb4b0f4a973dedebd07aae
    resource: repo://src/events/intake.ts
  - id: openwiki-source-80690b9a3f3f3869a85e9546
    resource: repo://src/events/processor.ts
  - id: openwiki-source-051ad8c2517fec2bdb13b875
    resource: repo://tests/data-contracts.test.ts
  - id: openwiki-source-2c06cf80275e23b20f07824a
    resource: repo://tests/s3-snapshot-adapter.test.ts
generated: { by: "openwiki/0.11.0", at: "2026-12-31T01:09:35.706Z" }
---

# バージョン付きデータ、来歴、スナップショット完全性

このシステムの分析読み取りは、可変の「最新ファイル群」ではなく、バージョンを持つ配信スナップショットを単位とする。`snapshots/current.json` は公開先を選ぶ小さな pointer にすぎず、実データの集合・スキーマ・生成条件はそのバージョンの manifest が固定する。地図と分析 API はこの検証済み repository を読み、preview archive は archive 内で検証した repository と forecast を一組で返す。

## 共通モデル

表契約は logical type、null 許容性、範囲・列挙制約、自然キー、分類規則を定義し、同じ定義から JSON Schema と Spark の `StructType` 相当を出力する。[`schemas.ts`](../../src/contracts/schemas.ts) の JSON Schema は未知の列を拒否し、主キー、スキーマ版、JST、CRS、レイヤー、分類規則もメタデータとして運ぶ。全テーブルの列が単に型に適合するだけでは足りず、配信時には行単位の契約と自然キーの一意性も検査される。

時間は JST を基準にする。たとえば予測の `ForecastDay` は JST の日付をもち、降水量は JST の時刻インデックスで表現される。予測地点の観測値は、系列全体が `null` なら未到着、受信済み系列内の `null` なら欠測である。これは「0」という観測値と別の状態であり、補完や集計でゼロに置き換えてはならない。

人流値にも同じ意味論が適用される。メトリクスは `NULL if unavailable; 0 means a recorded zero` と契約され、欠測・影響値は `NULL` のまま保持する。移動便数は feed の対象外なら `NULL` であり、ゼロ便を意味しない。消費側は値、欠測、対象外を表示・集計で区別する。

## 来歴とデータ分類

`dim_dataset_provenance` は `source_id` と不変な `dataset_version` を自然キーに、原典 URL、ライセンス、表示すべき attribution、取得時刻、原典バイトまたは receipt inventory の `content_sha256`、解釈メモを保持する。主要な分析表は `source_id`、`dataset_version`、`fetched_at_jst`、`data_classification` を必須とするため、結果を作った入力へ辿れる。

`data_classification` は生成方法を表すガバナンス情報であり、表ごとに許可値と分類規則がある。例として人流の事実表は observed または synthetic fixture、交通は scheduled または synthetic fixture、気象は observed、unverified auxiliary feed、または synthetic fixture を許容する。manifest もスナップショット全体の分類と notes を持ち、ロード時に各行・拡張データとの整合性を検証する。synthetic snapshot では、駐車場参照データにも synthetic な座標精度が要求される。

```mermaid
flowchart TD
    Ptr["snapshots/current.json pointer"] -->|"version and manifest key"| Man["versioned delivery manifest"]
    Man -->|"content hash row count classification"| Tables["versioned JSON tables"]
    Man -->|"content hash classification"| Extra["extensions parking tram network"]
    Tables --> Repo["validated delivery repository"]
    Extra --> Repo
    Repo --> Map["map and analytics consumers"]
    Prov["dim_dataset_provenance"] -->|"source version hash attribution"| Tables
    Archive["hashed preview archive"] --> ArchiveRepo["archive repository"]
    Archive --> Forecast["forecast response"]
    ArchiveRepo --> Preview["preview consumers"]
    Forecast --> Preview
    Missing["NULL missing or unavailable"] --> Map
    Missing --> Forecast
    Zero["0 recorded zero"] --> Map
    Zero --> Forecast
```

図: pointer が選択した manifest は、ハッシュ・件数・分類を伴う配信表を固定する。別のハッシュ検証済み preview archive は repository と forecast を同じ consumer に渡し、いずれの経路でも欠測とゼロを区別する。

## 配信の不変境界

配信形式は `toyama-pulse-delivery-json` である。pointer は version、対応する `snapshots/{version}/delivery-manifest.json`、JST の公開時刻を含み、任意の manifest パスを指せない。version は制限された文字列であり、`current.json` を version として使用できない。

manifest は format、schema version、snapshot version、timezone、CRS、全体分類、notes、生成メタデータ、必須表の集合を宣言する。各エントリはバージョン名前空間内の決まった key、行数、SHA-256 を持つ。拡張表、駐車場参照、路線網は任意だが、宣言されれば既知の型・パス・ハッシュ・行数の検証対象になる。

エクスポータは source の宣言済み Parquet part と行数の整合を確認してから、決定的な列順の JSON を各バージョン key に書き出し、そのハッシュで manifest を組み立てる。stage directory の `DeliverySnapshotAdapter.load()` が通った後でのみ pointer を書き、最後に stage を出力先へ rename する。既存の出力先に衝突した場合も、書こうとした全ファイルのハッシュが一致しなければ失敗する。従って公開される version は自己検証済みであり、pointer はその完全な集合を選ぶための最後の参照である。

ロードは manifest を検証した後、各 JSON 表のバイト列を SHA-256 と照合し、JSON、宣言行数、正確な列集合、行契約、自然キーの重複なしを検査する。失敗時に部分的な repository を返さない。これは map と分析クエリが新旧の表を混在させないための境界である。テストでは、欠けた pointer・manifest・表を利用不能として扱い、ハッシュ、JSON、行数、timezone、CRS、schema、行契約、pointer の矛盾を完全性エラーとして区別する。

## 読み取りの一貫性とキャッシュ

`S3SnapshotRepositoryProvider` は通常、各 `getRepository()` で pointer を読み直す。ただし同じ version の正常に検証済み repository は再利用し、同じ manifest を同時に要求したロードは共有する。新 pointer のロードが失敗すれば既存のキャッシュを新バージョンとして置換しない。さらに遅い旧リクエストが、後から観測された新 version のキャッシュを上書きしない。このため、各呼び出しは「その呼び出しが選んだ一つの version」を返し、正常終了済みの新しい snapshot を競合で失わない。

S3 adapter は `NoSuchKey`、`NotFound`、`NoSuchBucket`、HTTP 404、または空の object を `SnapshotUnavailableError` に変換する。アプリケーション層は利用不能を 503、完全性違反を 500 として扱う。固定版を指定する運用では pointer を参照せず、指定した version をロードする。

## アーカイブと予測の境界

[`toyama-archive.ts`](../../src/api/toyama-archive.ts) は preview archive の外側ハッシュを先に照合し、展開後には Fabric manifest が指定する既知の Parquet part だけを private な一時ディレクトリへ書き出す。part ごとのハッシュも検証し、既知の拡張 JSON、駐車場、路線網だけを受け入れる。イベント、日付、`ForecastResponse` は archive から読み出し、repository と forecast を同じ archive の戻り値として提供する。これも、任意パスの展開や未検証ファイルの混入を避ける archive 側のスナップショット境界である。

## 地図用イベント Feed は独立した表示契約

地図用の [`Feed`](../../src/events/intake.ts#L59-L65) は `{ version: 1, rows }` という表示形式で、各行にはイベントの表示項目、地図に描く範囲 (`rings`)、ラベル (`labels`)、出典 (`sources`) が入る。[生成処理](../../src/events/processor.ts#L8-L20) は収集結果から描画範囲のある行を選び、表示用の項目だけを書き出す。公開サイトは `/assets/map-events.json`、対象のチームプレビューは `event-areas` の `result` を読み、[同じ形式で検証する](../../apps/web/src/conversation/map-events.ts#L9-L65)。取得や検証に失敗しても直前に読み込めたイベント表示を保持し、人流データの読み込みとは独立している。

`Feed.version` はこの JSON の**形式版**であり、[分析 API の `x-snapshot-version`](../../src/api/router.ts#L82-L94) が示す repository の**データ版**ではない。[地図 ZIP のローダー](../../src/api/map-archive.ts#L6-L28) は検証した ZIP から観測を読む repository と予測を一組で返すが、別に取得する Feed はその ZIP の版には固定されない。

また、Feed は分析用の[イベント表](../../src/contracts/schemas.ts#L281-L304)の配信形式ではない。地図 ZIP にも含まれる `dim_event` と `dim_event_session` は、それぞれ `event_id` と `event_id`・`session_date_jst` を自然キーとする契約表である。ZIP 内の `events.json` も、[repository のイベント・会場を補うデータ](../../src/api/preview-events.ts#L5-L30)であり、別に取得する Feed ではない。

## 変更時のチェックリスト

- 表に列・制約・自然キー・分類規則を追加または変更する場合は、[`schemas.ts`](../../src/contracts/schemas.ts) を正とし、JSON Schema/Spark schema と行検証が同じ意味を保つようにする。
- 新しいデータ源は、分類だけでなく、source ID、dataset version、取得時刻、原典ハッシュ、ライセンスと attribution を provenance に結び付ける。
- 欠測、未到着、対象外を 0 に変換しない。API 型、表契約、表示・集計で `null` の意味を維持する。
- 配信に新しい必須表または補助データを加えるときは、manifest の宣言、固定 key、行数、SHA-256、分類および構造検証を同時に実装する。
- pointer を更新する前に、対象 version が全オブジェクトを含み、ハッシュ・契約検証を通過することを確認する。consumer は pointer と表を別々に「最新」として結合してはならない。

関連する運用フローは、[分析更新](../workflows/analytics-refresh.md)、[予測公開](../workflows/forecast-publication.md)、[地図データ配信](../workflows/map-data-delivery.md)、[イベントの収集と公開](../workflows/event-intake-and-publication.md) を参照する。データソースと静的特徴量の境界は [データソースと静的特徴量](../integrations/data-sources-and-static-features.md) にある。
