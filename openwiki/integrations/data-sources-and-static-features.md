---
type: integration-boundary
title: 外部データソースと空間特徴量ビルド
description: カメラ、GTFS、気象、イベント、空間参照データの出典・利用条件と、固定入力から分析・静的特徴量を再現する方法を説明する。Grok X・Web からのイベント候補収集は、既存のイベントマスターや人流予測とは別経路で扱う。
tags: [data-provenance, external-data, spatial-features, licensing, fixtures]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-31T01:09:35.706Z
sources:
  - id: openwiki-source-52ef514fe42424bed02c674c
    resource: repo://apps/event-mcp/server.ts
  - id: openwiki-source-03452589612ee349f3b35947
    resource: repo://apps/event-mcp/sources.json
  - id: openwiki-source-ee712802970cba4b94a244d6
    resource: repo://docs/adr/0010-event-intake.md
  - id: openwiki-source-1e07605334f059391f343091
    resource: repo://docs/data-contract.md
  - id: openwiki-source-a8efea2098e8c7b5f65624a4
    resource: repo://src/analytics/real-input.ts
  - id: openwiki-source-039363fd0de3b612733231e6
    resource: repo://src/passages/annual-events.ts
  - id: openwiki-source-271bc74dcea2aa0d62f1ac94
    resource: repo://src/passages/day-ahead.ts
  - id: openwiki-source-6716cdf5d6280b8674e44479
    resource: repo://src/passages/fetch.ts
  - id: openwiki-source-e4d906c6d0d8b85893ddcacf
    resource: repo://src/static-features/cli.ts
  - id: openwiki-source-04faf817a90c45ff5bab4265
    resource: repo://src/static-features/features.ts
  - id: openwiki-source-b12d55cef911e5bc737fa0f5
    resource: repo://src/static-features/urban-structure/cli.ts
  - id: openwiki-source-b2df5448fe718247058089fb
    resource: repo://src/static-features/urban-structure/features.ts
  - id: openwiki-source-5ffa996384a6bd9773537fc8
    resource: repo://src/static-features/urban-structure/real-inputs.ts
  - id: openwiki-source-6303e3430ded700fc3bc4526
    resource: repo://tests/mesh-plus.test.ts
  - id: openwiki-source-b98585c70f48657f2032194f
    resource: repo://tests/urban-structure.test.ts
generated: { by: "openwiki/0.11.0", at: "2026-12-31T01:09:35.706Z" }
---

# 外部データソースと空間特徴量ビルド

分析や静的特徴量を再現するには、外部サイトの最新値をビルド時に取りに行くのではなく、取得済みの原本と取得記録を固定し、使う版を選ぶ。正規化後もハッシュ、出典、取得時刻、利用条件、データ区分を追跡できるようにする。これは [版付きデータ契約](../concepts/versioned-data-contract.md) と [分析更新ワークフロー](../workflows/analytics-refresh.md) に共通する境界である。

## 入力の責務と出典

- **カメラ人流**: 日次 CSV と HTTP 結果を取得記録とともに保持する。参照地点マスタは公開システムの ID `01`〜`27`（52 台）を対象とするが、座標は公式の緯度経度ではなく、配置図・公開地図等から照合した WGS84 の参照点である。桁数を測位精度と解釈してはならない。[カメラ参照座標の根拠](../../data/reference/README.md)
- **GTFS**: ZIP 原本と配布履歴を版別に固定する。分析の予定便数は実際の乗客数・運行実績ではない。[データ契約](../../docs/data-contract.md#bronze)
- **気象**: 主入力は気象庁 obsdl の公式時別 CSV であり、補助的なカメラサイト CSV は別ソースとして扱う。補助値で主ソースの欠測を埋めない。[データ契約](../../docs/data-contract.md#ドメイン変換)
- **イベント**: 公表 URL と取得記録に基づく会場・日別セッションを固定入力にする。掲載がないことは、開催がなかったことを示さない。[イベントのデータ契約](../../docs/data-contract.md#silver)

原本の出典は `source_id`、`dataset_version`、取得日時、ライセンス注記、帰属文、SHA-256、データ区分で追跡する。Bronze の `bronze_receipt` は原本 URL、HTTP ステータス、文字コード、取得オプションも保持し、404 には原本ハッシュを設定しない。データ区分は観測・予定・推計・行政計画・仮想シナリオ・合成フィクスチャ・未検証を区別する。[契約の出典と区分](../../docs/data-contract.md#bronze)

## イベントの固定入力と新規候補は別経路

**イベントマスターと人流予測。** 分析でイベントを使う場合、選択マニフェストの `events` に SHA-256 付きのローカル入力を指定し、対象期間の日別セッションを取り込む。翌日の人流予測で使う年中行事補正は、分析のイベントマスターとは別のローカル入力 `annual-events.json` を参照し、公表・取得時刻がカットオフ以前の版から対象年の予定と前年の開催を確認する。取消や会場の条件も満たす場合に限って補正する。[分析の実入力ローダー](../../src/analytics/real-input.ts#L324-L389) · [年中行事の選択](../../src/passages/annual-events.ts#L68-L131)

**Grok X・Web の候補。** [候補ソース一覧](../../apps/event-mcp/sources.json) は駅周辺・総曲輪・広域の探索先をまとめたもので、公式・二次情報が混在する。掲載は巡回や転載の許可を意味しない。採用前に各ページの規約・取得条件・必要な帰属を個別に確認する。受付サーバーは渡された URL を取りに行かず、X と Web の観測を分けて未確認の候補として保存する。[受付の設計判断](../../docs/adr/0010-event-intake.md#adr-0010-富山市のイベント候補を独立して受け付ける)

候補が届いても、既存のイベントマスターや人流予測は更新されない。地図に掲載する場合も、配備担当者が選んだ受付記録から表示項目と出典 URL に絞った静的ファイルを作り、画面の再配備で差し替える。受付バケットや収集原文は公開せず、受付直後に自動公開もしない。詳細は [イベント候補の受付と公開](../workflows/event-intake-and-publication.md) と [公開版の設計判断](../../docs/adr/0010-event-intake.md#公開版のイベント表示) を参照。

## 実データ、フィクスチャ、秘密情報の境界

`toyama-analytics-input-v1` の入力選択は `real` または `synthetic` モードである。実データ入力は既に取得済みのローカル原本だけを読み、ロード中に外部取得や取得台帳の更新を行わない。選択マニフェストが指定する SHA-256 と実ファイルを照合し、取得時刻が `asOfJst` を過ぎた原本を拒否する。

合成モードは明示的な `allowSynthetic=true` を必要とし、全入力を `synthetic_fixture` とする。実データでは合成分類・合成座標・合成用 URL を拒否し、原本の出典 URL は認証情報を含まない HTTP(S) に限る。フィクスチャや CI に認証情報や実データ原本を置かない。実データの気象は `www.data.jma.go.jp/risk/obsdl/` を出典として要求する。[実入力ローダー](../../src/analytics/real-input.ts)

## カメラ取得の運用上の保護

カメラ取得は、対象日の翌日 01:00 JST（公開予定時刻）より前には開始しない。User-Agent を付け、要求は少なくとも 1 秒間隔、15 秒のタイムアウト、応答 1 MiB 上限で実行する。通信失敗、429、5xx は最大 3 回まで再試行し、`Retry-After` が長い場合、予算超過時、または連続 3 ターゲットの失敗時には停止する。各試行の結果は成功だけでなく 404 やエラーも取得記録に残す。[取得実装](../../src/passages/fetch.ts)

カメラ地点の照合で使う OpenStreetMap 由来の基準点・派生座標には ODbL 1.0 の表示・継承条件が適用される。参照マスタには市の人流データ、OpenStreetMap、国土地理院という出典が明記されている。ライセンスや帰属を失わせる二次成果物を作らず、原本ごとの `licenseNote` と `attributionText` を選択マニフェストに残す。[参照マスタのライセンス](../../data/reference/README.md)

## 取り込みから静的特徴量への境界

```mermaid
flowchart TD
    Ext["公開外部ソース"] --> Acquire["取得と receipt"]
    Acquire --> Frozen["固定済み原本とマニフェスト"]
    Fixture["明示的に選んだ合成フィクスチャ"] --> Verify["入力を検証"]
    Frozen --> Verify
    Verify --> Normalize["契約に沿った正規化"]
    Normalize --> Analytics["分析スナップショット"]
    Verify --> Spatial["静的空間特徴量ビルド"]
    Spatial --> Artifact["特徴量アーティファクト"]
    Discovery["Grok X・Web で探索"] --> Intake["候補受付と保存"]
    Intake --> Selection["配備担当者が掲載入力を選択"]
    Selection --> MapFeed["再配備で地図用の静的ファイルを公開"]
```

外部取得は原本を固定する前の工程であり、候補受付から分析・静的特徴量・人流予測への自動連携はない。

## メッシュ人口・施設特徴量

`mesh-plus` は、250 m メッシュの人口、人口増減、社会増減および商業徒歩圏・商業集積・公共施設フラグを、各カメラの 250 m / 500 m 円に面積按分して `gold_mesh_profile` と `gold_location_mesh_features` にする。欠損セルをゼロに置換せず、交差メッシュ数、欠損数、被覆率を併記するため、集計値とカバレッジを区別して読める。特徴量は統計基準日、公開時刻、有効期間を持ち、利用時点 `as_of_at_jst` より後に公開・基準化・有効開始された版、または失効した版を選ばない。[特徴量の生成と as-of 選択](../../src/static-features/features.ts) · [メッシュの契約テスト](../../tests/mesh-plus.test.ts)

実データ取得は [`src/static-features/toyama-mesh-plus.json`](../../src/static-features/toyama-mesh-plus.json) の URL と SHA-256 をピンとして使う。キャッシュ済み ZIP もハッシュを再検査し、ダウンロード内容がピンと異なれば停止して公開根拠と内容のレビューを要求する。取得台帳には URL、ハッシュ、バイト数、`Last-Modified`、JST 取得時刻を残す。実ビルドは 27 カメラ・`estimated` 分類を要求し、`--fixture` ビルドは `synthetic_fixture` の場所・マニフェストだけを受け入れる。[メッシュ CLI](../../src/static-features/cli.ts)

生成は一時ディレクトリで Parquet、JSON、カバレッジ要約を完成させてから公開する。同一出力先が既にある場合は、既存ファイルとバイト単位で同じ場合だけ再実行を許し、異なる内容での上書きを拒否する。[メッシュ CLI](../../src/static-features/cli.ts#L109-L137)

## 都市構造: Overture、道路交通センサス、市営駐車場

都市構造特徴量は、場所（POI）、道路、道路交通センサス、市営駐車場をカメラ半径ごとに集約する拡張テーブルである。POI は ID と同一分類・15 m 以内の同名候補を重複除去し、道路は円内にクリップした長さで密度・歩行者系比率・道路種別内訳を求める。道路交通センサスの未観測と値ゼロは別の状態として扱い、市営駐車場は R6（2024）参照値としてスコープを限定する。[都市構造の生成](../../src/static-features/urban-structure/features.ts) · [都市構造テスト](../../tests/urban-structure.test.ts)

実入力準備の前に `urban-structure:fetch` が国土交通省道路交通センサス CSV と Overture の対象範囲を取得する。センサス CSV はファイルごとの SHA-256 ピンに一致しなければ停止する。準備段階は、検証済みの取得記録、カメラ・センサス・駐車場の参照 JSON、抽出済み Overture を一つのローカル入力スナップショットにし、構成ファイルと抽出パートのハッシュから `dataset_version` を作る。ネットワーク資格情報や実アーカイブを fixture / CI に持ち込まず、合成 fixture は実データと同じ分類チェックと不変スナップショット規則で隔離する。[実入力の取得・準備](../../src/static-features/urban-structure/real-inputs.ts) · [都市構造 CLI](../../src/static-features/urban-structure/cli.ts)

都市構造も `stat_reference_date`、`published_at_jst`、有効期間で左結合する。公開境界より前、基準日より前、または有効期間外の特徴量は `null` となる。実ビルドは 27 カメラ × 2 半径の 54 行、再ビルド、Parquet、および独立した Python 出力との比較を検証し、品質レポートを出力する。[検証処理](../../src/static-features/urban-structure/cli.ts)

## 変更時のチェックリスト

1. 外部データを更新する前に、利用条件・必要な帰属・配布可否を確認する。元 URL、取得時刻、版、ハッシュ、分類を記録し、静的アーカイブの変更は新しいピンとレビューとして扱う。
2. 実データは取得済み原本と選択／取得台帳から組み立てる。CI や fixture には最小限の匿名合成データだけを置き、トークン、Cookie、Basic 認証付き URL、実データ原本を保存しない。
3. 位置は WGS84 の経度・緯度順、精度区分・根拠付きで扱う。推計参照点を高精度測量値や個人の移動履歴として扱わない。
4. 出力を更新する場合、既存スナップショットを上書きせず、新しい版として作り、ハッシュ・自然キー・被覆率・as-of 境界を検証する。運用上の公開手順は [予測公開ワークフロー](../workflows/forecast-publication.md) も参照する。
