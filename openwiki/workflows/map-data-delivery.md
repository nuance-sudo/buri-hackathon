---
type: ワークフロー
title: 地図データの配信と Web クライアント
description: Web 地図の起動から配信版の固定・照合・再取得、MapLibre 描画までを追う。版付きの人流・予測・予定ダイヤと、独立して更新するイベント表示の境界を示す。
tags: [web, map, api, snapshot, duckdb]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-31T01:09:35.706Z
sources:
  - id: openwiki-source-c65aba6c434688c96851466b
    resource: repo://apps/web/src/api/client.ts
  - id: openwiki-source-13ebb837d2797ab06496d36b
    resource: repo://apps/web/src/api/month-cache.ts
  - id: openwiki-source-2d6aa0beb78931188db72b23
    resource: repo://apps/web/src/api/pedestrian-month.ts
  - id: openwiki-source-1b589132a05fcfdecd7cc1d4
    resource: repo://apps/web/src/App.tsx
  - id: openwiki-source-19056bb66e9b6339c86899ef
    resource: repo://apps/web/src/calendar-weather.ts
  - id: openwiki-source-f234a1602b573d652eeef902
    resource: repo://apps/web/src/conversation/AssistFilters.tsx
  - id: openwiki-source-a841f751abd5b75549c81734
    resource: repo://apps/web/src/conversation/ConversationMap.tsx
  - id: openwiki-source-c04d505bd7504a40534465a1
    resource: repo://apps/web/src/conversation/ConversationPanel.js
  - id: openwiki-source-f6c851025be9aaf0b407e0e4
    resource: repo://apps/web/src/conversation/HeaderDate.tsx
  - id: openwiki-source-ef80b3a2b9b6b8507580c355
    resource: repo://apps/web/src/conversation/map-events.ts
  - id: openwiki-source-f6e447af5db5551eb98e219d
    resource: repo://apps/web/src/conversation/shared-read.ts
  - id: openwiki-source-e1b1de3961387edf4239fed0
    resource: repo://apps/web/src/conversation/snapshot.ts
  - id: openwiki-source-6df8f9b5aa261506661f6d11
    resource: repo://apps/web/src/forecast/ForecastView.tsx
  - id: openwiki-source-8e8b395281c4996e784ae3b5
    resource: repo://apps/web/src/main.tsx
  - id: openwiki-source-c54867528f68858b474b0e39
    resource: repo://apps/web/src/PreviewGate.tsx
  - id: openwiki-source-5e4c9491d6aaa6b941249fc8
    resource: repo://apps/web/src/pulse/attributes.ts
  - id: openwiki-source-57bf1b15c013b8a6dc3d6074
    resource: repo://apps/web/src/pulse/Calendar.tsx
  - id: openwiki-source-f9d219e7d4a371571586916d
    resource: repo://apps/web/src/pulse/EventOverview.tsx
  - id: openwiki-source-12a9773c3b569294185ae915
    resource: repo://apps/web/src/pulse/geometry.ts
  - id: openwiki-source-63e74589e94ce8c7e1f8acf8
    resource: repo://apps/web/src/pulse/Playback.tsx
  - id: openwiki-source-9999b3d079051fd99476e840
    resource: repo://apps/web/src/pulse/PulseMap.tsx
  - id: openwiki-source-d2aba88e6112178fed50557c
    resource: repo://apps/web/src/pulse/weather.ts
  - id: openwiki-source-9d447bd6a003d7e9a281e656
    resource: repo://apps/web/src/tram/analysis.ts
  - id: openwiki-source-95b1e97dca856b2dc1d85573
    resource: repo://src/adapters/fabric-snapshot.ts
  - id: openwiki-source-6c9eba7e8b8428d5303ec29c
    resource: repo://src/api/lambda.ts
  - id: openwiki-source-b9d8055988056c639c00dc24
    resource: repo://src/api/map-archive.ts
  - id: openwiki-source-cf3fc734dbea1499d4c721ad
    resource: repo://src/api/map-cache.ts
  - id: openwiki-source-3d930482db21f345024001c2
    resource: repo://src/api/map-entry.ts
  - id: openwiki-source-102875c3226fae6d9ad48b56
    resource: repo://src/api/map-web.ts
  - id: openwiki-source-65e1676c164a4235ca8cbb2e
    resource: repo://src/api/preview-auth.ts
  - id: openwiki-source-4fcf23541faa5c4104d1000b
    resource: repo://src/api/router.ts
  - id: openwiki-source-fc1dbc20671c86f51c630895
    resource: repo://src/api/toyama-archive.ts
  - id: openwiki-source-94d508c9543af6ae9dfcaee3
    resource: repo://src/api/toyama-lambda.ts
  - id: openwiki-source-5abe404365b4778080595cfd
    resource: repo://src/api/web-function.ts
  - id: openwiki-source-4b5d751610f33afea205cd05
    resource: repo://tests/calendar-areas.test.ts
  - id: openwiki-source-154f4164cfc1c558d0d74d5f
    resource: repo://tests/duckdb-web.test.ts
  - id: openwiki-source-6c069ed7519cb2fb292e33c8
    resource: repo://tests/map-web.test.ts
  - id: openwiki-source-9ab53cc1ea4895866f081b16
    resource: repo://tools/loop/tests/city-startup.e2e.mjs
generated: { by: "openwiki/0.11.0", at: "2026-12-31T01:09:35.706Z" }
---

## 起動から最初の地図まで

[main.tsx](../../apps/web/src/main.tsx#L5-L17) は、チームプレビューまたは公開サイトなら `PreviewGate`、それ以外なら URL と設定に応じて会話地図か `App` を起動する。[PreviewGate](../../apps/web/src/PreviewGate.tsx#L19-L77) は Cognito の認可コードフローを使い、ログイン情報をメモリーに置く。公開サイトでは `/event/status` を確認し、公開中はゲストで入場できる。どちらも [認証コンテキストを渡して会話地図を開く](../../apps/web/src/PreviewGate.tsx#L139-L148)。読み取り用の [API クライアント](../../apps/web/src/api/client.ts#L27-L52) はログイン時に Bearer トークンを付け、ゲストでは `/event/` を付ける。コンテキストがある場合は接続先の Origin を照合し、リダイレクトと Cookie 送信を無効にする。認証コンテキスト付きの `503` は中止されていなければ一度再試行し、`401` はゲートのセッション終了処理に渡す。会話の POST は [会話リクエスト](conversation-request.md) を参照。

会話地図の [openSnapshot](../../apps/web/src/conversation/snapshot.ts#L27-L69) は `VITE_MAP_BOOTSTRAP=true` なら `/map-bootstrap` を使う。それ以外は `/locations` を先に読み、その版を基準に日付一覧・路面電車網・予測を取得して最新の有効観測日を開く。独立したローカル予測には版ヘッダーがない場合の例外がある。`App` は一括取得ではなく、[日付一覧と地点・予測](../../apps/web/src/App.tsx#L60-L102) などを個別に取得する。

[共通ルーター](../../src/api/router.ts#L19-L105) は GET とクエリを検証してからリポジトリを取得する。`/forecast` と `/map-bootstrap` は予測を供給するサービスでのみ利用できる。`/map-bootstrap` は有効な観測地点がある最新日を選び、日付一覧・地点・路面電車網・当日の人流・天気・発車予定を予測とともに返す。DuckDB 読み取りは直列で、途中の失敗で止まる。成功応答の `x-snapshot-version` が配信版を示す。版の指定をブラウザーから送るのではなく、返された版を照合する。

```mermaid
flowchart TD
    Main["main.tsx"] -->|チームプレビューまたは公開サイト| Gate["PreviewGate"]
    Main -->|URL と設定で会話地図を選択| Chat["会話地図"]
    Main -->|その他| AppUI["App の個別取得"]
    Gate -->|ログインまたは期間内のゲスト入場| Chat
    Chat -->|一括取得を有効化| Bundle["/map-bootstrap の版と最新の有効観測日"]
    Chat -->|一括取得なし| Sites["/locations の版を基準に後続を照合"]
    Sites --> Latest["最新の有効観測日を開く"]
    Bundle --> Latest
```
起動条件と、会話地図が初期表示に使う配信版の決め方を示す。

## 配信入口とアーカイブの寿命

| 入口 | 認可と読み取りの境界 |
| --- | --- |
| [通常の Lambda](../../src/api/lambda.ts#L32-L66) | S3 のポインターまたは `SNAPSHOT_VERSION` を使う。固定版またはプレビュー用クライアントが設定されていれば [プレビュー認可](../../src/api/preview-auth.ts#L7-L25) を適用し、Origin、Gateway が検証した JWT の用途・クライアント・読み取りスコープを確認する。 |
| [富山向け Lambda](../../src/api/toyama-lambda.ts#L14-L88) | 通常経路はプレビュー認可。ゲスト用の明示的な地図経路は API Gateway が公開し、Lambda 側でも許可 Origin・GET・イベント設定を確認する。`/event/status` は公開期間の内外を返し、ゲストデータは期間内だけ取得できる。`DAILY_KEY` を ETag 付きで最短 60 秒間隔で確認し、更新が得られなければ保持中の版、まだなければ固定版を使う。呼び出し内のリポジトリと予測は同じアーカイブから取る。 |
| [公開地図 Web Function](../../src/api/map-web.ts#L17-L74) | Origin と経路を先に確認し、GET と、GET 向けで要求ヘッダーが Authorization のみ（またはなし）のプリフライトを処理する。通常 GET は [Cognito のアクセストークンと読み取りスコープ](../../src/api/map-entry.ts#L13-L15) を検証する。ゲスト GET はイベント専用の許可リスト（設定時のイベント面は別経路）と期間を使い、JWT でも期間外を通過できない。`/event/status` はデータを開かず公開状態を返す。 |

富山の [アーカイブローダー](../../src/api/map-archive.ts#L8-L35) は固定版の `preview.zip` または日次 ZIP を開き、日次版の識別子を ZIP のハッシュから作る。[ZIP リーダー](../../src/api/toyama-archive.ts#L19-L73) は ZIP と Parquet のハッシュを検証して一時ディレクトリに展開し、DuckDB を使うアダプターと `forecast.json` を同じ ZIP から返す。無条件の日付一覧には同梱の `dates.json` を使い、フィルター付きの一覧はリポジトリで読む。同期応答が肥大化しないよう、期間を指定する人流・天気の読み取りには条件に応じた日数制限がある。

Web Function の [世代キャッシュ](../../src/api/map-cache.ts#L11-L69) は日次 ZIP を [ETag で条件取得](../../src/api/map-entry.ts#L17-L38) し、更新確認を共有する。更新なし・取得失敗では実行中の世代を保持し、初回に日次版が得られなければ固定版を開く。新しい世代に切り替えても、旧世代を借りた読み取りが解放されるまでは旧アーカイブを閉じない。

版付き地図データの HTTP 応答は `Cache-Control: no-store` で、許可 Origin には `x-snapshot-version` を公開する。富山向けの両入口では `Accept-Encoding` に `gzip` があり、本文の長さが 1,024 を超えると圧縮する（Lambda プロキシ応答では base64 化）。Web Function の内部では、gzip を受理するクエリなしの `/map-bootstrap` の成功応答だけを世代内で再利用する。認可結果・任意のクエリ・失敗応答は保持しない。この内部再利用はブラウザーの HTTP キャッシュとは別である。

```mermaid
sequenceDiagram
    participant UI as ブラウザー
    participant API as 地図 Web Function
    participant GEN as 世代キャッシュ
    participant S3 as S3
    participant DB as ZIP と DuckDB
    opt Authorization を使うクロスオリジン読み取り
        UI->>API: OPTIONS プリフライト
        API-->>UI: 許可 Origin と GET を確認して応答
    end
    UI->>API: GET 版付き地図データ
    alt Origin または認可の条件を満たさない
        API-->>UI: データを開かず拒否
    else ログインまたはイベントゲストを許可
        API->>GEN: 世代を借りる
        opt 更新確認の時刻
            GEN->>S3: 日次 ZIP を ETag 付きで確認
            S3-->>GEN: 新 ZIP または更新なし
            Note over GEN: 新世代に切替後も旧世代は利用終了まで保持
        end
        alt 同世代のキャッシュ済み bootstrap
            GEN-->>API: 成功応答を再利用
        else 通常読み取りまたは初回 bootstrap
            GEN->>DB: 同じ版の観測と予測を読む
            DB-->>GEN: 地図データ
            GEN-->>API: 条件を満たせば gzip 圧縮
        end
        API-->>UI: no-store と x-snapshot-version
        API->>GEN: 世代を解放
        opt 後続応答が期待版と不一致
            Note over UI: 版が一致しない応答は採用しない
        end
    end
```
公開地図 Web Function の認可・世代固定と、ブラウザーでの版照合を示す。月キャッシュの破棄は `App` で新しい日付一覧を採用したときに行う。

## ブラウザーのキャッシュと版切り替え

- **会話地図**：`openSnapshot` が保持する版と後続読み取りの版を照合する。一括応答があれば最新日の人流・天気・発車予定を日別キャッシュに入れる。別日の読み取りは遅延実行し、比較用の人流と天気・発車予定を含む日別データは別々に保持する。[同一キーへの並行要求](../../apps/web/src/conversation/shared-read.ts#L1-L35) はスナップショット内で共有する。トークン更新は既存スナップショットや会話履歴を作り直さない。[初期化と読取処理](../../apps/web/src/conversation/snapshot.ts#L40-L56)、[日別データと認証更新](../../apps/web/src/conversation/snapshot.ts#L85-L189) を参照。
- **`App`**：[カレンダー](../../apps/web/src/api/pedestrian-month.ts#L11-L73) は `/pedestrian-dates` の版を基準とし、初回取得後は可視時の 5 分間隔の確認と可視化イベントで `/health` を読み、版が変われば日付一覧を再取得する。`/pedestrian-counts?month=…` の取得結果は版が一致した場合だけ使い、表示日を月の結果から取り出す。カレンダーをめくったときの先読みは失敗しても現在の表示を置き換えない。[MonthCache](../../apps/web/src/api/month-cache.ts#L1-L50) は直近利用の 3 か月分を保持し、同じ月の取得中の要求を共有する。日付一覧が置き換わると新しいキャッシュを作り、古い結果を破棄して進行中の取得も中止する。
- **不一致時**：[useApi](../../apps/web/src/api/client.ts#L55-L83) は期待版を渡された読み取りだけを照合する。`App` のプレビュー構成では天気・予測などがこの境界を使うが、すべての補助読み取りが照合対象ではない。不一致はエラーとして表示し、`App` は [65 秒後の再取得](../../apps/web/src/App.tsx#L243-L254) と [手動の再取得](../../apps/web/src/App.tsx#L340-L343) を用意する。

## 地図に何を描くか

- **観測と差分**：`App` の日付別表示は日単位に取り出した観測値を使い、平日・土日祝平均は `/pedestrian-profiles` を使う。差分ピンは日付別なら基準日との差、平均なら土日祝と平日の差を描く。[App の集計](../../apps/web/src/App.tsx#L142-L214) と [凡例](../../apps/web/src/App.tsx#L416-L432) を参照。[PulseMap](../../apps/web/src/pulse/PulseMap.tsx#L523-L542) は選択時刻の地点データを MapLibre の GeoJSON ソースに反映し、ゼロと欠測を区別する。
- **予測**：会話地図は [発行済み CPU 予測だけ](../../apps/web/src/conversation/snapshot.ts#L60-L69) を予測日として扱う。`App` はカメラ地点と一致する予測日を地図に載せ、実測が取得できれば照合に使う。[ForecastView](../../apps/web/src/forecast/ForecastView.tsx#L117-L194) はエリア・地点と「予測」「実測」「予測 − 実測」の切り替え、精度・出典を提供し、過去検証と事前発行を区別する。地図の差分は丸め前の予測と実測から計算する。発行側は [予測の公開](forecast-publication.md) を参照。
- **路面電車**：停留所、`/transit-network`、`/transit-stop-hourly` を重ね、選択時刻の GTFS **予定発車**を線・停留所・ポップアップに反映する。取得対象は観測日一覧にある日で、`App` の平均モードでもダイヤは平均せず該当する日種別の参照日を使う。[参照日の選択](../../apps/web/src/tram/analysis.ts#L80-L85)、[地図更新](../../apps/web/src/pulse/PulseMap.tsx#L491-L513)、[発車本数ラベル](../../apps/web/src/pulse/PulseMap.tsx#L682-L691) を参照。
- **属性と周辺情報**：年代別ピンや属性・二地点比較には月別のコンパクトな結果ではなく、日付範囲を指定した `/pedestrian-counts` の明細を使う。属性ドロワーと二地点比較は地点ごとに読み取る。年代選択は実測に切り替え、非対応・分類なし・欠測をゼロとは区別する。[属性フック](../../apps/web/src/pulse/attributes.ts#L6-L45) を参照。`App` のドロワーは `/location-context` の周辺特徴量も受け取り、3D の属性色は単一の実測時刻で属性合計が表示中の通過数と一致するときに限る。[取得条件](../../apps/web/src/App.tsx#L149-L179)、[着色条件](../../apps/web/src/App.tsx#L225-L232)、[ドロワー](../../apps/web/src/App.tsx#L489-L500) を参照。

## 人流の版から独立したイベント表示

会話地図の [useEventSchedule](../../apps/web/src/conversation/map-events.ts#L29-L95) は人流の初期化・版照合とは別にイベント面を読み、応答を検証し、各取得の終了から 15 分後に再取得する。公開サイトでは同一 Origin の `/assets/map-events.json` を使い、認証コンテキストと `VITE_EVENT_AREAS=true` があれば API を優先する。API の初回成功前に取得・検証に失敗すると静的 JSON へフォールバックし、成功後の失敗では前回の表示を維持する。チームプレビューでは、機能が有効でログインしている場合に API を使う。通常の取得失敗で人流を取り直すことはない（共有 API クライアントの `401` はセッション終了扱い）。

`EVENT_BUCKET` が設定された [Web Function](../../src/api/map-entry.ts#L40-L48) は、認可後に `/event-areas` または公開期間中の `/event/event-areas` を処理し、世代を借りる前に `events/derived/map-events.json` を読む。[富山向け Lambda](../../src/api/toyama-lambda.ts#L64-L79) では通常のプレビュー認可を通った GET だけが対象で、`PUBLIC_EVENT` が設定されていれば提供しない。どちらも版付きの `/events` や `/map-bootstrap` とは別で、イベント面に `x-snapshot-version` は付かない。受付と公開作業は [イベントの受付と公開](event-intake-and-publication.md) を参照。

選択日に重なる会場範囲をポリゴンで描く。同じ範囲の催しはまとめ、別の会場範囲は分ける。複数の範囲があれば番号ピンを付け、ピンや「開催エリア」の一覧で会場を選ぶとその範囲へ寄る。「全エリアを表示」では全範囲に合わせる。面をクリックしても概要を開ける。[イベント概要](../../apps/web/src/pulse/EventOverview.tsx#L4-L37) は会場・催し名・開催期間と、情報があれば JST の時刻、分類、料金区分、Web や X の告知リンクを表示する。[範囲の集約](../../apps/web/src/conversation/map-events.ts#L109-L152) と [MapLibre の表示処理](../../apps/web/src/pulse/PulseMap.tsx#L540-L594) を参照。

会話地図は初期カメラを富山駅前（エリア `1`）に置く。日付変更やイベント面の取得だけでは移動せず、手動で動かしたカメラや会話で選んだ地点を保つ。通常は時刻を自動再生し、動きの抑制を指定した場合やパネルを開いた状態で起動した場合は停止して始まる。カレンダーを開くと停止する。[初期カメラ](../../apps/web/src/pulse/PulseMap.tsx#L383-L409)、[再生制御](../../apps/web/src/pulse/Playback.tsx#L14-L44)、[カレンダー起動](../../apps/web/src/conversation/HeaderDate.tsx#L105-L126) を参照。

### カレンダーで選べる日と天気

実測も予測もなくイベントだけがある日を単日で選ぶと「イベントのみ」と表示する。人流値と時刻操作を隠し、会場範囲と背景地図を残す。「人流に戻る」で元の人流日へ戻れる。[日付の選択](../../apps/web/src/conversation/HeaderDate.tsx#L32-L44) と [会話地図の時間操作](../../apps/web/src/conversation/ConversationMap.tsx#L248-L269) を参照。

[会話地図のカレンダー](../../apps/web/src/conversation/AssistFilters.tsx#L50-L136) は実測日・予測日とイベント期間を同じ月表示に載せる。開催日は印と催し名を表示し、選択日の一覧には会場と開催期間も載せる。複数月にまたがる催しでは、開始日・終了日だけでなく途中の月も候補になる。天気は [表示月の `/weather-hourly`](../../apps/web/src/calendar-weather.ts#L6-L32) を人流の版と照合し、JST 正午の有効な観測を使う。当日以降の予測日に正午の観測がなければ、降水予報がある場合に「予」の印付きで区別する。天気取得のエラーはカレンダー内に表示する。[`App` のカレンダー](../../apps/web/src/pulse/Calendar.tsx#L69-L194) も正午の天気を使い、降水予報の代用は当日以降かつ過去検証日以外に限る。曜日・土日・祝日や、日計と全地点欠測・観測未着・観測なしの違いも示す。地図本体の時刻とレイヤーは JST の選択時刻で更新し、会話地図の天気演出にはその時刻の観測を使う。`App` の予測表示では降水予報を使う。[会話地図の天気](../../apps/web/src/conversation/ConversationMap.tsx#L157-L184)、[`App` の天気](../../apps/web/src/App.tsx#L253-L260) を参照。

## 検証と関連情報

[map-web.test.ts](../../tests/map-web.test.ts#L53-L141) は不正な Origin・認証や期間外のゲストがデータのリースを取得できないこと、正当な GET がリースを解放することを確認する。[duckdb-web.test.ts](../../tests/duckdb-web.test.ts#L93-L165) は合成 ZIP とループバック HTTP を使い、イベント型と比較用 Web サーバーの一括応答を照合する。版更新をまたぐ並行読み取りでは、旧要求と新要求がそれぞれの版と予測を返すことを確認する。

[city-startup.e2e.mjs](../../tools/loop/tests/city-startup.e2e.mjs#L10-L50) は、3D 街並みの場合だけ街並みデータを最初の地図 API と並行に一度取得し、失敗時にはグリッドに切り替えて手動で再試行できることを確認する。[calendar-areas.test.ts](../../tests/calendar-areas.test.ts#L13-L37) は、開催期間の両端と途中の月、同じ範囲での集約、富山駅の北口・南口の分離、開催期間と出典の保持を確認する。

版・データ分類の契約は [版付きデータ契約](../concepts/versioned-data-contract.md)、デプロイ時の境界は [AWS デプロイとガードレール](../operations/aws-deployment-and-guardrails.md)、実行時の確認手順は [ローカルと AWS の検証](../operations/local-and-aws-validation.md) を参照。
