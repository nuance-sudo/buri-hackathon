# 富山地方気象台の2026年初期データ

出典は[気象庁ホームページ](https://www.data.jma.go.jp/risk/obsdl/)（[公共データ利用規約第1.0版](https://www.jma.go.jp/jma/kishou/info/coment.html)）。[toyama-2026.zip](toyama-2026.zip) は2026年12月31日に取得した富山地方気象台（47607）の時別CSVを原本のまま圧縮したもの。取得日時は各原本の先頭行にある。ファイル名は要求期間の開始日と終了日。取得フォームは [form](../../src/api/daily-weather.ts) で再現できる。配信時に原本ごとの SHA-256 を記録する。

2025年12月31日は年初0時の瞬間値に使用する。2026年1月1日〜12月30日の364日を対象とし、気温・積雪・天気は正時、降水量・降雪・日照時間は翌正時の前1時間値を使う。時別天気は気象庁コード703を日本語に加工する。欠測と現象なしは区別する。10月27日・28日の正午は天気が欠測。12月31日は翌日以降に日次取得する。

予報は [Open-Meteo](https://open-meteo.com/)（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）を加工。気象庁の観測値とは区別して表示する。
2d9c3027a3ee3cb37bb516836a367f53942ebb40574cb5642245c420d8b577c4  data/weather/toyama-2026.zip
