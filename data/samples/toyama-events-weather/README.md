# 富山市のイベント・気象 実データサンプル

取得・照合日は **2026-12-06（Asia/Tokyo）**。仕様確認・調査の再現用です。**Stage 1 の自動テストから参照しないでください。** 自動テスト用データは [匿名合成 fixture](../../fixtures/synthetic/events-weather/README.md) にあります。

| ファイル | 内容と再配布根拠 |
| --- | --- |
| [events_master.json](events_master.json) | イベント名称、日時、場所などの事実項目。開催日時は公表値 `scheduled`。出典と確認時刻、座標参照点、4 組 × 2 日のソース URL・HTTP ステータス・取得時刻・応答本文の SHA-256 を記録。イベント案内の原文・画像・資料は収録せず、公式ページへリンクする |
| [jma_obsdl_20260613.csv](jma_obsdl_20260613.csv) | 気象庁「過去の気象データ・ダウンロード」の添付 CSV 原本。取得 08:18:01 JST、富山の 2026-06-13 時別値 24 行、気温・降水量・日照時間、現象なし情報・品質情報・均質番号。CP932 互換・BOM なし・CRLF |
| [jma_etrn_hourly_extract.csv](jma_etrn_hourly_extract.csv) | 気象庁「過去の気象データ検索」の比較 8 日 × 24 行を UTF-8 CSV に加工。時別表の日付・時刻ラベル、値・品質記号、天気アイコンの代替テキストを抽出。降水量・日照時間・降雪は前 1 時間の量。取得 URL・取得時刻はマスタの `verification[].sources.station` |

気象庁資料の出典は「気象庁ホームページ」です。公共データ利用規約第 1.0 版に基づき、出典を表示して再配布しています。時別表の CSV は TOYAMA PULSE が抽出・加工したファイルです。 [気象庁ダウンロード](https://www.data.jma.go.jp/risk/obsdl/) · [過去の気象データ検索](https://www.data.jma.go.jp/stats/etrn/) · [気象庁利用規約](https://www.jma.go.jp/jma/kishou/info/coment.html)

ダウンロード CSV の再取得は、地点を「富山」、時別値で「気温」「降水量」「日照時間」、開始日・終了日とも 2026-06-13 とし、注意が必要な値と均質番号を保持する数値形式を選びます。取得時刻と後日の品質改訂によってハッシュは変わり得ます。

参照座標の出典は国土地理院の住所検索です。小数第 6 位に丸めて掲載しています。人流比較の出典は「富山市 AI カメラ人流データ」です。同サイトの気象 CSV は気象データ固有の再配布条件と上流出典を確認できていないため、取得先と照合結果を記録しています。GTFS の出典は GTFS データリポジトリ・富山地方鉄道（CC0 1.0）です。 [調査記録](../../../docs/events-weather-data.md) · [富山市の利用条件](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html) · [国土地理院利用規約](https://maps.gsi.go.jp/help/termsofuse.html)
