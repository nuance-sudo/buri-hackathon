# 翌日予測でイベントの予定を検証する

[#31](https://github.com/nuance-sudo/buri-hackathon/issues/31) のイベント部分と [#27](https://github.com/nuance-sudo/buri-hackathon/issues/27) の比較実験用。既存モデルの予測を固定し、予定を使って予測人数を補正した場合の差を調べる。公開画面や本番予測には反映しない。

## 再現手順

リポジトリのルートで実行する。Python 標準ライブラリで動く。実データや生成物の保存先は Git 管理外の `walkthrough/` とする。

```sh
python -m tools.forecast.event_adjust walkthrough/calendar.json walkthrough/rows.csv \
  --first-test 2026-11-01 --mode strict > walkthrough/strict.csv
.venv/bin/python -m pytest -q tools/loop/tests/test_event_schedule.py tools/loop/tests/test_event_adjust.py
```

[予定の選択](../tools/forecast/event_schedule.py) に渡す JSON 配列には、開催回ごとに一意な ID を付ける。延期や中止を記録するときは同じ ID で全項目を保持した版を追記する。次は合成例。

```json
[{
  "id": "market-1", "name": "テスト市", "venue": "駅前広場",
  "date": "2026-11-02", "start": "10:30", "end": "14:00",
  "sites": ["07"], "status": "scheduled", "kind": "local",
  "published_at": "2026-10-20T12:00:00+09:00",
  "fetched_at": "2026-10-21T09:00:00+09:00",
  "source": "https://example.test/market"
}]
```

- 日付と時刻は日本時間。終了不明は `null`、同日末の終了は `24:00` とする。複数日開催は日ごとに分割する。`sites` は想定する影響地点の ID で、地理的な距離や実際の経路は表さない。
- 日付を絞る前に、対象日前日 21 時までの最新公表版を選ぶ。`cancelled` や移動後の日付を見て古い予定を除く。同時刻で矛盾する版はエラーにする。公表日しか分からない場合は当日 23:59:59 JST に置いて利用開始を遅らせる。公表時刻が不明なら `null` を使う。
- 既定の `strict` は公表と取得の両方が締切以前の版だけを使う。`published` は公表日時のみによる過去再現で、本文の事後更新を排除できない。`exploratory` はさらに公表日不明で内容に相違のない単一予定を補う。取得時刻はこのモードでも必須。
- 人流 CSV は `date,location_id,hour,actual,combined`。日付は YYYY-MM-DD、地点は文字列、時は 0〜23。欠測は空欄とし、実測のゼロを残す。入力は地点・日・時ごとに 1 行とする。`combined` は各発行時点までの情報で別途算出した基準予測。欠測なら出力しない。入力予測の作成時刻や実測の品質は上流で確認する。

## 予測前に前年の開催実績を調べる

[実績検索](../tools/forecast/event_history.py) は、翌日の予定と前年の開催結果を照合する。主催者や自治体の実績を確認したら、下の合成例のように JSON 配列に追記する。予定と実績の両方に、年をまたいで共通の `series_id`（試合なら対戦カードまで）、`venue_id`、`metric`、`duration_days`（全開催日数、省略時は 1）を付ける。表記揺れのある名称で自動的に同一視しない。

```json
[{
  "id": "market-2025", "name": "テスト市", "date": "2025-11-03",
  "series_id": "annual-market", "venue_id": "station-square",
  "metric": "visits", "duration_days": 1, "value": 1200,
  "published_at": "2025-11-06T23:59:59+09:00",
  "fetched_at": "2025-11-07T10:30:00+09:00",
  "source": "https://example.test/market/report"
}]
```

```sh
data_dir="$(git worktree list --porcelain | sed -n '1s/^worktree //p')/walkthrough"
python -m tools.forecast.event_history "$data_dir/calendar.json" "$data_dir/event-history.json" \
  --target 2026-11-02
python -m pytest -q tools/loop/tests/test_event_history.py
```

- 上の予定例にこの実績と同じ4項目を加えると、`matched` と参考値 1,200 が返る。実績の `date` は開催初日、`value` は全期間の人数。入場者数（`attendance`）、延べ人数（`visits`）、出走者数（`starters`）を分ける。複数日分を各日の人数として足し込まない。
- 予定と実績は前日21時（日本時間）までに公表・取得したものに限定する。実績は開催回・指標ごとに一意の ID を使い、訂正は同じ ID で追記する。公表日しか分からない場合はその日の 23:59:59、日時不明なら `null` として検索から除外する。取得日を過去に戻さない。
- 予定は既存の strict モードで選ぶ。実績は ID ごとに最新公表・最新取得の順で版を決め、対象日の前年（暦年）かつ4項目が一致するものを探す。該当なし（`no_match`）、複数候補（`ambiguous`）、照合キー不足（`missing_key`）では `reference_value` を `null` とする。記録上の 0 人は保持する。
- `matches` の原典、会場、対象範囲を確認し、1件なら前年と同規模と仮定した目安にできる。駅の時間別通行人数への換算は未検証で、基準予測や既存の補正処理は変更しない。実績台帳は対象が限られ、未収録は開催なしを意味しない。再配布条件を確認できていない原典の実績はローカルで管理し、Git には合成例のみ含める。

## 同じ地点と時刻で比べる候補

[補正スクリプト](../tools/forecast/event_adjust.py) の出力には、基準予測 `base`、対象の予定 ID 群 `events`、試合開始からの相対時刻 `offset`、学習例数 `samples` が含まれる。予定を見つけられなかった枠では全候補が基準予測と一致する。未収録の行事があるため開催の有無は断定できない。

| 列 | 補正方法 |
| --- | --- |
| blanket | 対象の時間を一律で 10% 増やす |
| rule | 一般の催事（local）は開催中に 10% 増やす。大規模な催事（large）はさらに前後各 2 時間を 20% 増やす。試合（game）は開始の 2 時間前、1 時間前、2 時間後、3 時間後を 10% 増やす。重複時は最大の率を 1 回使う |
| games_only | 試合の対象時間に、地点・相対時刻別の過去の「実測 − 基準予測」の中央値 × n / (n + 4) を加える。n は有効な学習例数。0 件なら補正せず、予測の下限は 0 人 |
| mixed | 試合の枠には games_only、残りには rule を適用する |

一般・大規模の対象は開催時間と前後各 2 時間。端数を含む時間は開催中に含め、終了不明なら開始の時間帯とその前 2 時間に限る。試合は開始の時台を 0 とした −2〜+3 の 6 時間。+2 と +3 は帰路を想定した仮説。いずれも当日の範囲に限る。複数の試合が同じ地点・時に重なる場合は推定対象が曖昧なため停止する。

学習に使う実測は [既存の公開遅延の仮定](../tools/forecast/backtest.py) に従い、観測翌日正午まで待つ。テスト初回の発行締切までに利用可能な行で固定し、以降は実測を読まない。係数や率は研究用の仮定で、来場者数や人流への因果効果を表さない。

## 研究の範囲と制約

2026 年 10 月〜12 月 12 日に対象を限定した。調査元は [富山グラウジーズ](https://grouses.jp/news/detail/id=24549)、[富山県](https://www.pref.toyama.jp/1405/houdoushiryo/r08/toyamamarathon.html)、[富山市](https://www.city.toyama.lg.jp/bunka/b_event/bookdaytoyamaeki.html)、[主催者の公表資料](https://prtimes.jp/main/html/rd/p/000001030.000007466.html) など。公開日・出典 URL と開催の事実を手元で記録し、掲載文・写真・ロゴを転載しない。公開日と取得日の違いを記録し、原典別の再配布条件が未確認の予定表と実測は公開対象に含めない。

10 月のホーム 6 試合で補正を固定し、11 月 1 日〜12 月 12 日の 4 試合で比較する。基準は [降水予測を含む実験](https://github.com/nuance-sudo/buri-hackathon/pull/56) の combined。前日 21 時の取得を証明できる予定がなく、主比較は published による探索。5〜23 時の実測・基準予測・7 日前実測が揃った行を全候補で共有する。7 日前が欠けたマラソン当日は別集計とする。日程の後追い調査と少数の試合による結果なので、次期の未使用データで確認する。GTFS、距離計算、休日の拡張、今後の全日程の収集は別作業。
