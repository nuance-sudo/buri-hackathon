# 翌日予測でイベントの予定を検証する

[#31](https://github.com/nuance-sudo/buri-hackathon/issues/31) のイベント部分と [#27](https://github.com/nuance-sudo/buri-hackathon/issues/27) の比較実験用。既存モデルの予測を固定し、予定を使って予測人数を補正した場合の差を調べる。この実験の補正は公開画面や本番予測には反映しない。山王まつりなど 5 行事には、前年の実測を使う別方式を[ローカルの翌日予測](forecast-daily.md#年次行事の翌日予測)に追加した。

## 公式日程の台帳から入力を作る

収集先と確認例は[富山駅・総曲輪のイベント収集元](event-sources.md)を参照。

[手動確認した予定](../data/reference/toyama_event_schedule.json)を[変換ツール](../tools/forecast/event_register.py)で開催日ごとの版に展開する。下の比較実験で使う場合は引数の calendar.json を calendar-31.json に置き換える。

```sh
mkdir -p walkthrough
python -m tools.forecast.event_register > walkthrough/calendar-31.json
python -m tools.forecast.event_register --day 2027-01-01
```

- 初回の収録範囲はグランドプラザの点灯式（12/11）とエコリンク（2026/12/12〜2027/1/11）。[富山市](https://www.city.toyama.lg.jp/bunka/b_event/1006575.html)の12/4更新日を日末に置き、冬休みの範囲は[富山市観光協会](https://www.toyamashi-kankoukyoukai.jp/event/ecorink-2026/)で補った。補足の公表時刻は不明で、当時の内容を再現できるのは取得後に限る。両ページの告知事実と出典のみを転記し、本文・画像の転載許諾は未確認。開催実績の確認は含まない。
- sessions は初回予定日をキーとし、値は現在の予定日、開始、終了の順。変更時は同じ edition と初回予定日で対象日だけの版を追記する。中止は status を cancelled とし、削除で表現しない。全会期の中止なら全対象日を含める。取得時刻と出典も更新する。
- --day は strict 専用。地点、時台、開催前・中・後と会場までの参考距離を出す。地点17からの162.7 mは[会場住所点への直線距離](../data/reference/README.md)。対象地点は仮説。出力は部分収録（partial）で、空でも開催なしとは判断できない。初回取得が12/30朝のため、締切に間に合うのは12/31分から。アプリのカレンダーと本番の年次行事ファイルは更新しない。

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
