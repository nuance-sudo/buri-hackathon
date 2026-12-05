# イベント・気象の匿名合成 fixture

Stage 1 のオフライン検証用。すべて合成値で、出典 URL は IANA 予約ドメイン `example.invalid` の識別子です。日時は `Asia/Tokyo`、参照座標は `EPSG:4326` の経度・緯度順です。

| ファイル | 検証するケース |
| --- | --- |
| [events_master.json](events_master.json) | 開始・終了確定、日付のみ、日別時刻を持つ複数日。複数日催事が観測期間の最終日をまたぐ例と、観測期間外の例 |
| [station_hourly.csv](station_hourly.csv) | 時間別表の数値・記号を転記した合成 CSV（UTF-8）。時刻列は区間の終了時刻。降水の `--`、欠測 `×`、未観測等の空欄、準正常値 `0.4)`、数値 `0.0` |
| [weather_20010210.csv](weather_20010210.csv) | CP932・CRLF・ヘッダーなし。時、天気表示ラベル、気温相当値、積雪深相当値。24 行中 1 行は欠測の合成例 |
| [comparison.json](comparison.json) | 同地点・同曜日・同時間帯の比較。区間の開始時刻をキーにした気象の期待値、比較区間内の未計測と、基準値ゼロの増減率 |
