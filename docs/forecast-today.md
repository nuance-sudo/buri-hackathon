# 昨日の実測が届いたら今日の予測を更新する

[富山市 AI カメラシステム](https://toyama-ai.com/toyama_aicamera/) の公開予定は観測の翌日 01 時（日本時間）です。2026 年 12 月 13 日昼に富山駅構内・南北自由通路と SOGAWA BASE 南側で確認したところ、当日分の日次 CSV は HTTP 404 で、[検索用 CSV](https://toyama-ai.com/toyama_aicamera/db/) でも最新は 12 月 12 日でした。観測時間は 05〜23 時台。利用時には [富山市のデータを利用している旨を表示](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html) します。

[前日夜の予測](forecast-daily.md#翌日版の基準モデル) は対象日の 2 日前までの通行量を使います。切り替え後の前日夜の初回版と補正版、当日版、午後版は CPU Lambda の Chronos-3 Small を基準にします。当日版では前日の実測が届き次第、Small で先の時間帯を予測し直します。今日の朝の混雑はこの公開データからは分かりません。[AWS の日次運用](forecast-flow.md)に組み込んだ [#28](https://github.com/nuance-sudo/buri-hackathon/issues/28) の当日更新を、以下の手順でローカルでも確認できます。前日発行の件数や評価とは分けて扱います。

## 実行

Linux の flock、Node.js、[CPU 推論環境](forecast-backtest.md#再現手順) と [Small のモデルファイル](forecast-daily.md#small-のモデルファイル) を使います。[日次収集](passages-update.md) で直近 28 日分の原本と台帳を準備し、同じ保存先を指定します。履歴を用意しない場合は、取得できた日だけを使い、過去の空きは欠測のままになります。

```sh
npm run build
export CHRONOS_PYTHON="$PWD/.artifacts/forecast-env/bin/python"
export CHRONOS_MODEL_DIR="$PWD/.artifacts/chronos-small"
npm run forecast:today -- --root .artifacts/passages
```

- 1 回の実行で前日の未着地点を確認し、取得時刻が締切以前の最新の有効版を選びます。01 時までは公式サイトにアクセスしません。取得済みの訂正を調べる場合は日次収集の `--refresh` を別途実行します。同じ台帳に対する別の取得処理とは重ねません。
- `--watch` で終了まで 15 分間隔で繰り返します。未着の再照会は地点ごとに 1 時間以上空けます。通信失敗は標準エラーに記録し、取得できた地点と別途届いた時間別実測を使います。長い Retry-After や繰り返す 429 で収集が停止した場合、そのプロセスは以降の外部アクセスを止めます。再開は配信元の待機時間を守ってから行います。最初から通信を止める場合は `--offline` を使います。
- 前日分が全地点未着で当日の実測もない場合は待機します。入力版が変わらなければモデルを再実行しません。新しい版では直近 672 時間の欠測位置を保ち、品質が ok の計測ゼロは使い、注記なし終日ゼロと障害日は除きます。履歴が全欠測の地点は予測も null です。
- 出力先は `<root>/intraday/YYYY-MM-DD/` です。発行時点でまだ始まっていない時台だけを保存します。12 時 13 分の発行なら 13〜23 時台、23 時以降は新規発行なしです。発行ごとに固有の JSON を残し、成功後にだけ `latest.json` を切り替えます。ファイルは読み取り専用として扱います。入力の取得時刻・ハッシュ、締切、発行時刻、モデル版、地点別の予測中央値を記録します。Web 地図、分析 API、クラウドの定期実行には接続していません。

## 別の提供元から当日の時間別実測を受け取れる場合

`--hourly-dir .artifacts/hourly` を追加すると、そのディレクトリの当日分 `YYYY-MM-DD.csv` も確認します。提供元の利用条件を確認した、同じ地点・同じ定義の集計値を使います。以下は合成例です。時刻は JST の +09:00 または UTC の Z、文字コードは UTF-8 です。

```csv
location_id,observed_at_jst,fetched_at_jst,passing_count
07,2026-12-13T10:00:00+09:00,2026-12-13T11:05:00+09:00,120
07,2026-12-13T11:00:00+09:00,2026-12-13T12:05:00+09:00,0
```

観測時刻は 1 時間の開始、取得時刻はその時間の終了以降に受領した時刻です。未来に取得する行は使いません。空欄は欠測で 0 は実測です。後から届いた訂正を優先し、同一取得時刻の矛盾はエラーにします。前の版で使用した行は、次のファイルに行がなくても保持します。ファイルは書き終えてから一括で置き換えます。

## 検証

```sh
npm test -- tests/hourly.test.ts tests/update-today.test.ts tests/passages.test.ts
.venv/bin/python -m pytest -q tools/loop/tests/test_forecast_intraday.py tools/loop/tests/test_chronos.py tools/loop/tests/test_forecast_backtest.py
make verify
```

合成入力で前日分の遅着、部分取得、当日分の訂正、再実行、発行境界、失敗後の履歴保持を検証します。実測の公開時刻と収集時刻には差があるので、過去の一括取得データで精度を比較した結果は実運用の発行実績に含めません。

[翌日版の発行・実測との照合・CPU Lambda の運用](forecast-daily.md) では当日更新も同じ台帳で処理します。
