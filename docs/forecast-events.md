# 翌日予測でイベントの予定を検証する

[#31](https://github.com/nuance-sudo/buri-hackathon/issues/31) のイベント部分と [#27](https://github.com/nuance-sudo/buri-hackathon/issues/27) の比較実験用。既存モデルの予測を固定し、予定を使って予測人数を補正した場合の差を調べる。この実験の補正は公開画面や本番予測には反映しない。山王まつりなど 5 行事には、前年の実測を使う別方式を[ローカルの翌日予測](forecast-daily.md#年次行事の翌日予測)に追加した。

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

## 前日までに取得した予定を地点別に出す

[#26](https://github.com/nuance-sudo/buri-hackathon/issues/26) の結合前に、[地点別の出力](../tools/forecast/event_hours.py)で予定の重なりと空欄を確認する。上の合成例を calendar.json に保存した場合は次のように実行する。

```sh
python -m tools.forecast.event_hours calendar.json 2026-11-02 07 06
```

指定順に各地点の 0〜23 時台を出す。`as_of` は前日 21 時 JST で、選択は strict に固定する。例では 07 の 08〜09 時台が before、10〜13 時台が during、14〜15 時台が after。06 は全時間で `event_id` と `phase` が空欄になる。空欄は条件に合う予定がないことだけを示す。未収録や取得遅れも含むため、開催なしと断定しない。

同時刻に複数の予定があれば ID 順に複数行を残す。人流を二重計上しないよう、結合前に `date,location_id,hour,as_of` ごとに予定をまとめる。地点 ID は先頭のゼロを保持する。複数日開催は日別の ID を使い、同じ開催回の各日に共通の `edition_id`、各年に共通の `series_id` を付ける。学習と評価は開催回単位で分ける。

## 初開催の地点別予測を通常版と比べる

日次発行は[年次行事の判定](forecast-daily.md#年次行事の翌日予測)を先に行う。比較可能な前年実績がなければ通常の予測を維持する。初開催や比較できない開催回で、地点ごとの影響を事前に想定できるときだけ、発行後に[比較版](../tools/forecast/event_comparison.py)を手動で作る。配信・日次台帳の予測は置き換えない。

上の合成例に次の項目を追加する。指示には告知から分かる内容と、観測地点が会場の内外どちらにあり、どの程度の変化を見込むかを書く。変化を判断できない地点は省く。

```json
{
  "steering_reason": "first",
  "prepared_at": "2026-10-21T10:00:00+09:00",
  "site_prompts": {
    "07": "A market is held in the station passage. A small temporary upward level shift is expected."
  }
}
```

- 初開催は `first`、比較可能な実績がない回は `no_comparable_history`。指示の確定時刻 `prepared_at` はオフセット付きで記録する。指示を変更した場合も版を残し、時刻を遡らせない。公表・取得・指示確定の締切は前日21時と初回版の入力締切の早い方。
- 同じ地点で前年補正済み、同日に複数の予定がある、終了時刻や指示が不明、開催中の通常予測が全枠欠測のいずれかなら比較を見送る。`skipped` に理由を記録する。予定自体が締切外の地点は出力しない。
- [発行時の人流を復元](../src/passages/event-comparison.ts)し、初回版と入力の記録が異なれば停止する。元の受領履歴を含む台帳のコピーを使う。実行対象は固定版 Small の初回予測に限る。

### ローカル実行

リポジトリ直下で npm の依存関係を準備し、比較専用の Python 環境を作る。重みの取得にネットワークを使い、推論は CPU でオフライン実行する。パスは手元の台帳と予定表に合わせる。出力には新規ファイルを指定する。

```sh
npm run build
uv venv --python 3.12 .artifacts/compare-env
uv pip install --python .artifacts/compare-env/bin/python --index https://download.pytorch.org/whl/cpu \
  'torch==2.12.0+cpu' chronos-forecasting==3.0.0 transformers==5.14.1 numpy==2.5.5 pandas==3.1.2
mkdir -p .artifacts/small .artifacts/qwen
for f in config.json model.safetensors; do
  curl -fsSL "https://huggingface.co/amazon/chronos-3-small/resolve/807c03969daac1d7048aa2af2b7dadcee11d4747/$f" -o ".artifacts/small/$f"
done
for f in config.json model.safetensors tokenizer.json tokenizer_config.json; do
  curl -fsSL "https://huggingface.co/Qwen/Qwen3-Embedding-0.6B/resolve/97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3/$f" -o ".artifacts/qwen/$f"
done
CHRONOS_MODEL_DIR=.artifacts/small .artifacts/compare-env/bin/python -m tools.forecast.event_comparison \
  .artifacts/ledger 2026-11-02 calendar.json .artifacts/comparison.json
```

結果の各地点には発行済みの `base`、指示なしの `control`、指示ありの `comparison` が各24枠入る。文章指定時は対称平均が無効になるため、文章の効果は同じ設定の control と comparison で比べる。通常版の欠測は両方で維持する。開催中（`hours`）と05〜23時台を別々に、共通の有効枠で集計する。[採用判断](adr/0008-aws-hackathon.md#イベント予測の使い分け)

## 冬の予定の照合（2026 年 12 月 19 日 JST）

12 月〜翌 1 月の候補を抽出した。全市の網羅調査や開催実績の確認はしていない。各サイトの予定表の再配布条件は未確認のため、事実の照合と手元での集計に限り、本文・画像・実データは収録しない。

- [BOOK DAY とやま駅](https://bookdaytoyama.net/2026/03/11/2026nittei/)は[市の案内](https://www.city.toyama.lg.jp/bunka/b_event/bookdaytoyamaeki.html)とも一致し、[前年度](https://bookdaytoyama.net/2025/04/08/20250410_bookday/)と同じ通路・時間帯・無料入場。12 月分は後追い。[越中大手市場](https://www.ooteichiba.com/)は屋内外に分かれる特別回で、公表日時も不明。通常回から前年補正を流用しない。
- [キッズサンタ](https://toyama-stationcity.jp/event/detail.php?id=39853)は初開催。取得は 19 日朝で 20 日分だけが締切内。11 は建物西側で、館内の効果は測れない。19 日を学習に使わず、20 日の開催中と 05〜23 時台を後日比較する。
- [BuriKaigi 本会](https://burikaigi.dev/news/2026-11-25/)は[前年](https://burikaigi.dev/2026/)と同じ富山国際会議場。1 月 8・9 日を前年 1 月 9・10 日に順に対応付ける。既存の[年次行事の補正対象時間](../src/passages/annual-events.ts)を日の開閉時刻に代用せず、日別の時間確認まで本会の入力を保留した。[初開催の展示](https://burikaigi.dev/)は公表日不明で除外し、本会との併催も単独効果の評価には使わない。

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
