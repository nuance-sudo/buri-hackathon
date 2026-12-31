---
type: ワークフロー
title: イベント候補の受付・集約・地図公開
description: Grok の候補を非公開の MCP v2 受付記録に保存し、地図表示用に絞り込む流れを説明する。S3 通知で更新する認証付き試行と、配備担当者が選んだ記録から作る公開版を区別する。
tags: [events, mcp, map, publication]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-31T01:09:35.706Z
sources:
  - id: openwiki-source-9d44b68138ada6fb4b34921f
    resource: repo://apps/event-mcp/main.ts
  - id: openwiki-source-f29030c02ff0df3d501470b2
    resource: repo://apps/event-mcp/observations.ts
  - id: openwiki-source-e305902b762d9646c4708da9
    resource: repo://apps/event-mcp/README.md
  - id: openwiki-source-e74b1b56ecba36ca2fd789f5
    resource: repo://apps/event-mcp/sandbox.ts
  - id: openwiki-source-52ef514fe42424bed02c674c
    resource: repo://apps/event-mcp/server.ts
  - id: openwiki-source-39cce699ebcc511e33f6a942
    resource: repo://apps/event-mcp/test.mjs
  - id: openwiki-source-ef80b3a2b9b6b8507580c355
    resource: repo://apps/web/src/conversation/map-events.ts
  - id: openwiki-source-ee712802970cba4b94a244d6
    resource: repo://docs/adr/0010-event-intake.md
  - id: openwiki-source-33bced92c7fb3245a55ed953
    resource: repo://docs/aws-preview.md
  - id: openwiki-source-4078867a781ef8968c5a6e1d
    resource: repo://infra/cdk/event-mcp.ts
  - id: openwiki-source-03c1c947edc5b626ac66dede
    resource: repo://infra/cdk/toyama-pulse-api-stack.ts
  - id: openwiki-source-94d508c9543af6ae9dfcaee3
    resource: repo://src/api/toyama-lambda.ts
  - id: openwiki-source-65bb4b0f4a973dedebd07aae
    resource: repo://src/events/intake.ts
  - id: openwiki-source-80690b9a3f3f3869a85e9546
    resource: repo://src/events/processor.ts
  - id: openwiki-source-fd6514752e342faf85d86855
    resource: repo://src/events/public-feed.ts
  - id: openwiki-source-1071471887519483aeba5ed3
    resource: repo://tests/event-processor.test.ts
  - id: openwiki-source-905dc9ac5c4909a756ded02b
    resource: repo://tests/public-feed.test.ts
generated: { by: "openwiki/0.11.0", at: "2026-12-31T01:09:35.706Z" }
---

# イベント候補の受付・集約・地図公開

**候補の受付は公開ではない。** Grok からの報告は専用の非公開バケットに未確認の状態で保存する。試行用の自動集約と公開用の手動書き出しは、地図用の変換処理を共有するが、配信先も更新の契機も異なる。どちらも既存の `/events`、イベントマスター、人流予測への投入経路ではない。[設計判断](../../docs/adr/0010-event-intake.md)

```mermaid
flowchart TD
  Grok["Grok の X・Web 探索"] --> Mcp["Bearer 認証付き MCP 受付"]
  Mcp --> Raw["非公開の v2 受付記録"]
  Raw -->|通常候補の S3 作成通知・有効化時のみ| Rebuild["単一ライターが両方の通常履歴を全再構築"]
  Rebuild -->|有効な結果のみ| Derived["非公開の events/derived/map-events.json"]
  Rebuild -->|読取失敗・空・上限超過| KeepTrial["試行用の直前版を保持"]
  Derived --> Trial["認証付き GET /event-areas"]
  Raw -->|配備担当者が選定| Local["ローカルの受付 JSON"]
  Local --> Export["公開用の検証・書き出し"]
  Export -->|有効な結果のみ| File["公開用の静的 JSON"]
  Export -->|不正入力・空・上限超過| KeepPublic["既存の出力を置き換えない"]
  File -->|画面と一緒に配備| Public["公開 /assets/map-events.json"]
```
*試行は S3 通知で更新し、公開版は担当者が選んだ入力から画面の再配備で差し替える。試行の出力がそのまま公開されることはない。*

## 非公開の MCP 受付

`list_venues` と `list_sources` は探索範囲・会場例と初期収集元候補を返す。`save_event_candidates` は X と Web を分け、候補ゼロでも実行記録を受け付ける。`save_source_candidates` は新しい収集元候補、`report_source_issue` は初期候補のリンク切れ・移転・更新停止の報告を別に保存する。サーバーは報告された URL を取得せず、巡回を始めない。既知イベントの読み取りも提供しない。[MCP サーバー](../../apps/event-mcp/server.ts#L66-L118)

保存するのは、`run_id`、結果（`success`・`partial`・`failed`）、項目、受信時に付ける `fetched_at`、`version: 2`、`verification: "pending"` を含む受付記録。`partial` と `failed` には失敗理由が必須で、`failed` の項目は空にする。通常の候補は `events/raw/grok-x/` または `events/raw/grok-web/`、収集元候補と問題報告は `events/sources/candidates/` と `events/sources/issues/` に入る。

v2 は、単一の動員見込みで上書きせず、開催回ごとに `observations` を残す。観測ごとに出典 URL と種別、公表時刻と観測時刻を持ち、会期全体・日・公演枠・会場などの範囲、実人数と延べ人数、申込と来場実績を区別する。過去の開催回は `previous_editions` に分け、延期前の日程とは区別する。旧 `expected_attendance` は範囲不明の参考値で、新形式との見込みの二重入力は拒否する。厳密な評価の候補になるのは、公表・観測・受信のすべてが締切以前と分かる観測だけであり、予測へ自動投入する仕組みではない。[観測の定義](../../apps/event-mcp/observations.ts#L13-L68)

同じ実行枠に同じ内容・配列順で再送すると同じキーになり、`If-None-Match: *` による条件付き保存で上書きせず `duplicate` を返す。時刻はキーに含まれず、内容の訂正は別ファイルになる。`test-` で始まる実行 ID は `events/test/` に隔離され、通常集約には入らない。AWS を使わない sandbox では同じツールを同一プロセスまたは stdio で試せるが、受付 ID の記憶は非永続である。[保存処理](../../apps/event-mcp/main.ts#L19-L28)・[検証手順](../../apps/event-mcp/README.md#v2-を-aws-なしで試す)

受付専用の [CDK スタック](../../infra/cdk/event-mcp.ts) は分析 API や画面の配備と分離されている。`POST /mcp` はアプリで Bearer を検証し、`Origin` 付きの要求を拒否する。受信用ロールは非公開バケットの所定の接頭辞に条件付きで書き込めるが、候補の読み取り・一覧・削除やマスターへの書き込みはできない。

## 照合と地図用の最小データ

通常の候補受付のうち成功・部分成功を使い、同じ収集チャネル・内容・結果のバッチは重複集計しない。候補は正規化した名称、開催期間（終了日なしは開始日と同じ扱い）、会場で照合する。同じ条件でも開始時刻が異なれば別公演。時刻のない候補は既知の開始時刻が一つのときだけその公演に寄せる。統合した出典 URL は重複を除いて保持する。掲載対象は `scheduled` と `changed` で、`cancelled` や `postponed` の記録を除いても、以前の告知が自動で取り消されるわけではない。日付や会場が変わった記録の新旧も自動では照合しない。[照合処理](../../src/events/intake.ts#L57-L133)

会場ごとに、サーバーが名称の完全一致で付けた `venue_reference`、対象地域内の `reported_point`、既知の会場名の順に位置を探す。告知に載った座標は `reported_point` として参照点とは別に保持する。複数会場の範囲を描け、行に描画可能な範囲がまだなければ主会場を試す。広場・公園などは概略の円、山王祭は複数の通りを囲む定義済みの範囲で示す。最寄りカメラの位置で代用せず、有効な日付や描ける範囲がない候補は地図に載らない。[位置と概略範囲](../../src/events/intake.ts#L3-L55)

両経路が出力するのは `version: 1` と `rows`。各行の許可項目はイベント名、会場名、開始・終了の日付と時刻、分類、入場区分、概略範囲の座標列とラベル、出典 URL に限る。生の受付記録、告知原文、動員観測、過去回、実行 ID や確認状態などの管理情報は出さない。[出力の許可リスト](../../src/events/processor.ts#L8-L21)

## 試行と公開で異なる更新手順

### 試行：S3 通知と認証付き `/event-areas`

既定では無効。`eventAreas=true` で有効にすると、通常の X・Web 候補への S3 オブジェクト作成通知で Lambda が起動する。同時実行数は 1。通知の対象だけを差分適用せず、両方の接頭辞の全履歴を読み直すため、再通知や順序の逆転に対応できる。既存分は有効化後の最初の対象通知で読み込まれ、保存済みというだけでは通知されない。全件読み取りなので、処理枠 2 分の小規模試行向けである。[CDK の通知設定](../../infra/cdk/event-mcp.ts#L65-L93)・[集約処理](../../src/events/processor.ts#L23-L59)

読み取り・解析に失敗した場合、地図に出せる行が空の場合、または JSON が 4,000,000 バイトを超える場合は `events/derived/map-events.json` を更新せず、直前版があれば保持する。試行の認証付き `GET /event-areas` は候補バケットを指定したプレビュー API に追加され、候補バケットの読取権限はこの派生ファイル一つに限る。ゲスト用の経路からは読めず、ブラウザが生データに接続することもない。[API の権限とルート](../../infra/cdk/toyama-pulse-api-stack.ts#L205-L233)・[読取処理](../../src/api/toyama-lambda.ts#L46-L82)

### 公開：選んだ受付 JSON を画面と一緒に配備

配備担当者が日程・会場・出典を確認して選んだローカルの受付 JSON を、公開画面のビルド後、配備用 ZIP の作成前に [公開用の書き出し処理](../../src/events/public-feed.ts#L17-L69) に渡す。原本は配信ディレクトリや Git に置かない。受付 v2 の通常記録として地図に使う項目を検証し、`apps/web/dist/assets/map-events.json` を生成する。不正な入力、空の結果、4,000,000 バイト超過では失敗し、既存の出力は置き換えない。正常時だけ一時ファイルをリネームする。画面と一緒に配備した `/assets/map-events.json` は認証なしで読めるが、地図画面自体の認証条件は維持される。公開のために受付バケットを公開したり、公開用の分析 API に受付データの読取権限を追加したりしない。[公開版の判断](../../docs/adr/0010-event-intake.md#公開版のイベント表示)・[公開用の更新手順](../../docs/aws-preview.md#公開するイベントの更新)

### 画面での読み分けと確認

公開画面は静的ファイルを認証情報なしで取得する。非公開のチームプレビューでは、`VITE_EVENT_AREAS=true` かつゲストではない認証済み利用者にだけ試行 API を使う。どちらも地図を開いたときと以降 15 分ごとに取得し、通信・解析に失敗しても直前の表示を保持する。選んだ日が会期内ならイベントが表示され、人流の実測・予測がない日でもイベントだけを見られる。日程・会場の変更は概要の出典で確認する。[画面の取得・日付絞り込み](../../apps/web/src/conversation/map-events.ts#L28-L98)

検証では、[MCP のテスト](../../apps/event-mcp/test.mjs)で再送・隔離・stdio、[試行のテスト](../../tests/event-processor.test.ts)で読取失敗時の非更新と API のアクセス境界、[公開のテスト](../../tests/public-feed.test.ts)で不正入力の拒否と許可項目への絞り込みを確認できる。

関連: [地図データ配信](map-data-delivery.md)・[予測の公開](forecast-publication.md)・[ローカルと AWS での検証](../operations/local-and-aws-validation.md)
