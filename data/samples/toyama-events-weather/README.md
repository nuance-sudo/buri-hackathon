# 富山市のイベント・気象 実データサンプル

イベント・人流・GTFS の調査は **2026-12-06**、気象庁 CSV の取得は **2026-12-07**（いずれも JST）です。仕様確認・調査の再現用です。**Stage 1 の自動テストから参照しないでください。** 自動テスト用データは [匿名合成 fixture](../../fixtures/synthetic/events-weather/README.md) にあります。

| ファイル | 内容と再配布根拠 |
| --- | --- |
| [events_master.json](events_master.json) | イベント名称、日時、場所などの事実項目。開催日時は公表値 `scheduled`。出典と確認時刻、座標参照点、4 組 × 2 日のソース URL・HTTP ステータス・取得時刻・応答本文の SHA-256 を記録。イベント案内の原文・画像・資料は収録せず、公式ページへリンクする |

## 気象庁 obsdl の日別原本

富山地方気象台（47607）の時別値を日別に 24 行ずつ保存しています。添付 CSV の CP932・BOM なし・CRLF を維持しています。日ごとの取得日時、HTTP ステータス、SHA-256、原本パスと POST フォームはイベントマスタの `verification[].sources.station` にあります。

| 対象日（JST） | 添付 CSV 原本 |
| --- | --- |
| 2025-03-16 | [jma_obsdl_20250316.csv](jma_obsdl_20250316.csv) |
| 2025-03-23 | [jma_obsdl_20250323.csv](jma_obsdl_20250323.csv) |
| 2026-06-06 | [jma_obsdl_20260606.csv](jma_obsdl_20260606.csv) |
| 2026-06-13 | [jma_obsdl_20260613.csv](jma_obsdl_20260613.csv) |
| 2026-09-19 | [jma_obsdl_20260919.csv](jma_obsdl_20260919.csv) |
| 2026-09-20 | [jma_obsdl_20260920.csv](jma_obsdl_20260920.csv) |
| 2026-09-26 | [jma_obsdl_20260926.csv](jma_obsdl_20260926.csv) |
| 2026-09-27 | [jma_obsdl_20260927.csv](jma_obsdl_20260927.csv) |

再取得時は地点「富山」、データ種類「時別値」を選び、開始日・終了日を対象日でそろえます。選択する 8 要素は気温（201）、降水量（101）、日照時間（401）、降雪（503）、積雪（501）、相対湿度（605）、風向・風速（301）、天気（703）です。風向と風速は 1 要素から 2 項目が出力されます。CSV は「すべて数値」で、現象なし情報、利用上注意が必要な値と品質情報、均質番号を保持します。取得時刻や後日の品質改訂によってハッシュは変わり得ます。

出典は「気象庁ホームページ」です。公共データ利用規約第 1.0 版に基づき、出典を表示して原本を再配布しています。 [気象庁 過去の気象データ・ダウンロード](https://www.data.jma.go.jp/risk/obsdl/) · [CSV 仕様](https://www.data.jma.go.jp/risk/obsdl/top/help3.html) · [気象庁利用規約](https://www.jma.go.jp/jma/kishou/info/coment.html)

参照座標の出典は国土地理院の住所検索です。小数第 6 位に丸めて掲載しています。人流比較の出典は「富山市 AI カメラ人流データ」です。同サイトの気象 CSV は気象データ固有の再配布条件と上流出典を確認できていないため、取得先と照合結果を記録しています。GTFS の出典は GTFS データリポジトリ・富山地方鉄道（CC0 1.0）です。 [調査記録](../../../docs/events-weather-data.md) · [富山市の利用条件](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html) · [国土地理院利用規約](https://maps.gsi.go.jp/help/termsofuse.html)
