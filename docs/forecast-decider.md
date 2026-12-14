# 日本語のイベント告知を分類する

日次運用では [OpenAI Decisions API](#日次運用の告知分類) を使う。Strands Decider の CPU 検証と過去の結果は比較資料として残す。

[#31](https://github.com/nuance-sudo/buri-hackathon/issues/31) の予定表を補うため、告知文から「会場の環境」と「参加形式」を選ぶ。合成テストと、[実在するイベントの告知を使った検証](#公開されたイベント告知での検証) を分けて記録する。

## 過去の CPU 検証環境を準備する

Linux x86_64、Python 3.13、uv を使用する。リポジトリのルートで以下を実行する。

```sh
tools/forecast/decider_cpu.sh setup
tools/forecast/decider_cpu.sh smoke
```

- [準備スクリプト](../tools/forecast/decider_cpu.sh) は [CPU 用の依存関係](../tools/forecast/requirements-decider-cpu.txt) を専用の `.artifacts/decider/env` に入れる。初回はパッケージと重みをダウンロードする。モデルを置く `.artifacts/decider/hf` は約 4.5 GiB、専用環境は約 1.1 GiB。uv のキャッシュと作業領域も別途必要。
- 2 回目以降は `smoke` のみで実行できる。モデルの取得を無効にしてローカルの重みを読み、4 件を順番に処理する。GPU、AWS 認証、OpenAI API キーは不要。サーバーを常駐させない。
- [Strands Decider 0.4.0](https://pypi.org/project/strands-decider/0.4.0/) と [2B Qwen3.5 v1](https://huggingface.co/StrandsAgents/strands-decider-2B-qwen3.5-v1-2610) を使用する。[Qwen3.5-2B-Base](https://huggingface.co/Qwen/Qwen3.5-2B-Base) の版も固定し、読み込み前にアダプターの provenance.json と照合する。どちらのモデルも Apache-2.0。重みは Git に追加しない。
- [公式の実行手順](https://github.com/strands-labs/strands-decider/blob/main/docs/inference.md) は CPU に対応する。今回の環境では標準の CPU 読み込みで本体を float32 に展開すると重みだけで約 7 GiB 必要になる。[実験コード](../tools/forecast/decider_smoke.py) は 0.4.0 の内部メソッドを上書きした専用クラスで bfloat16 のまま読み込む。インストール済みライブラリは変更しない。標準設定との数値差は未検証。メモリに収まりきらないと重みの再読み込みが増え、CPU によっては演算も遅い。バージョン変更時には再検証する。

## 結果の読み方

[合成告知](../tools/forecast/decider_cases.json) の state だけをモデルに渡す。setting は indoor、outdoor、covered、unknown の 4 択。format は seated、walk_in、unknown の 3 択。資料に明記されない場合は unknown を選べるようにする。出力 JSON の matched は両方の正解と一致した件数。load_seconds は初期読み込み、seconds は各告知の 2 問をまとめて処理した秒数。分類の不一致は結果に残し、読み込みや出力形式の失敗と区別する。

合成例が少なく、いずれも記載が明確なため、実在の行事での精度は分からない。実データで比較する場合は公表・取得の時刻を保存し、予測の締切時点で分かっていた資料だけを使う。同一イベントの別日や改訂版を独立した事例と数えず、会場の固定情報だけを使った分類とも比較する。参加形式をそのまま来場者の増減に換算しない。

## 公開されたイベント告知での検証

2026 年 12 月 13 日、[イベント予定による補正](forecast-events.md) と同じ期間で、告知の分類と人流予測の誤差を分けて調べた。CPU で上記の固定版と同じ設問を使った。以下は公表ページを後日取得した探索的な再現実験である。

### 告知から会場と参加形式を読み取れるか

11 月 1 日〜12 月 12 日の主評価に含まれた 9 件の告知から、開催場所や参加方法、概要を記した部分を抜粋した。ホーム戦では見出しと詳細ページへの案内を使った。画像やリンク先、予定表の区分はモデルに渡していない。ホーム戦の 4 件は告知の書式がほぼ同じなので、分類の集計には最初の 1 件だけを使った。残り 3 件も個別に推論し、予測の比較には各試合の判定を使った。

通路での物販や体験は屋根付き・入退場自由、アリーナで座席券を販売する公演は屋内・指定席として、推論前に参照値を決めた。バナーやチケット購入ページに誘導するだけの文からは会場も参加形式も不明とした。これは文脈を含めた読み取りとの一致を測る基準で、主催者が各属性を明記したとは限らない。

| 告知 | 参照値 | Decider の判定 |
| --- | --- | --- |
| [ホーム戦 11/7](https://grouses.jp/news/game_20261107/) | 不明・不明 | 不明・不明 |
| [TGC 富山](https://prtimes.jp/main/html/rd/p/000001030.000007466.html) | 屋内・指定席 | 屋内・指定席 |
| [くすりのまちとやま巡りフェスタ](https://www.city.toyama.lg.jp/bunka/b_event/1019540.html) | 屋根付き通路・入退場自由 | 屋根付き通路・入退場自由 |
| [すし駅弁サミット](https://www.pref.toyama.jp/102211/1128sushiekiben.html) | 屋根付き通路・入退場自由 | 屋根付き通路・入退場自由 |
| [BOOK DAY とやま駅](https://www.city.toyama.lg.jp/bunka/b_event/bookdaytoyamaeki.html) | 屋根付き通路・入退場自由 | 屋根付き通路・入退場自由 |
| [富山パープルマルシェ](https://world-ibd-day0519-event.site/purple-marche-toyama-2026-program/) | 屋根付き通路・入退場自由 | 屋根付き通路・入退場自由 |

追加で確認した [ホーム戦 11/12](https://grouses.jp/news/game_20261112/)、[ホーム戦 12/6](https://grouses.jp/news/game_20261206/)、[ホーム戦 12/12](https://grouses.jp/news/game_20261212_20261213/) の判定は、いずれも 11/7 と同じだった。

6 種類すべてで、会場と参加形式の両方が参照値と一致した。予定表の会場だけでアリーナを屋内・指定席、駅の通路を屋根付き・入退場自由と割り当てると、両方の一致は 5 件だった。違いはホーム戦の告知で、会場や座席が抜粋に書かれていないときに「不明」を選べたかどうかだった。

この 6 件には屋外の事例がない。判定は読み取り方にも依存する。例えば、駅の自由通路を「屋根付き」とするには場所についての知識が要る。屋根の有無や入退場の自由、座席の指定が抜粋に明記されていない項目を「不明」とする厳しい基準では、両項目が一致するのはホーム戦の 1 件だけとなる。実際の催事の形態については、[TGC の座席案内](https://tgc.girlswalker.com/toyama/2026/ticket/) など、別の資料に記載がある場合もある。

### 分類の結果で人流予測を切り替えるとどうなるか

[降水予報まで使った予測](forecast-rain.md) を起点に、次の 4 通りを同じ実測で採点した。前日 21 時までに公表されたとみなせる予定を選び、5〜23 時台に実測・前週値・基準予測がそろう地点と時間を使った。試合と催事が重なる時間は試合を優先した。

- **補正なし** はイベント情報を使わない。
- **予定表** は一般・大規模の催事には時間帯別の増加率を、試合には 10 月のホーム 6 試合で求めた補正を使う。
- **Decider 併用** は会場と参加形式の両方を判定できた場合だけ予定表の補正を使う。一方でも不明なら補正なしに戻す。増加率や試合の補正量は変更していない。
- **催事のみ** は試合の補正を一律に見送る。分類モデルを使わず同じ結果が得られるかを調べるために加えた。

1 地点・1 時間あたりの平均絶対誤差（MAE、人）は次の通り。小さいほど実測に近い。

| 対象 | 枠数 | 補正なし | 予定表 | Decider 併用 | 催事のみ |
| --- | ---: | ---: | ---: | ---: | ---: |
| 全体 | 18,278 | 52.82 | 52.84 | 52.64 | 52.64 |
| イベント対象 | 287 | 221.87 | 223.08 | 210.46 | 210.46 |
| 試合 | 168 | 148.15 | 169.71 | 148.15 | 148.15 |
| 催事 | 119 | 325.95 | 298.43 | 298.43 | 298.43 |

予定表だけの補正と比べると、イベント対象の MAE は 5.7% 下がった。4 試合すべてで判定が「不明」となり、試合の補正を見送ったためである。催事だけを補正する単純な方法と予測値は全枠で一致し、Decider を加えた分の改善は確認できなかった。予定表だけの補正に比べて、対象の 7 日中 3 日で改善、1 日で悪化、3 日で変化がなかった。リンク先の情報や画像も読めば試合の判定が変わる可能性がある。

主評価は過去の誤差を知ったうえで同じ期間を再利用している。予定の公表日と取得日時の両方を前日 21 時までに限定すると、当時の取得記録を確認できる対象は 0 件だった。今後の検証では告知の版と予測を事前に保存し、試合以外の屋内公演や別会場の催事でも比較する。

## 日次運用の告知分類

[CPU Lambda](forecast-flow.md) から [OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions) の `POST /v1/decisions` を呼ぶ。日次処理で GPU Lambda や Strands Decider は起動しない。

- 予測対象が BuriKaigi で、開催予定・同会場・前年実績の条件を満たし、追加版が未発行の夜だけが対象。短期運用では 2027 年 1 月 8・9 日分が該当する。通信停止中、オフライン、通常の予測試験では呼び出さない。
- [告知の取得](../tools/forecast/event_labels.py) は主催者の [前年](https://burikaigi.dev/2026/) と [当年](https://burikaigi.dev/) のページに限る。固定の年・名称・会場を確認し、各年最大 600 文字の公開抜粋と固定の設問を送る。人流、予測、台帳、個人用の入力を送る経路は設けない。
- [分類処理](../tools/forecast/event_decisions.py) は各年 1 リクエストで会場環境と参加形式を選ぶ。応答の名前と選択肢を検証し、両年で同じ項目に明確な差が出た場合だけ追加版で前年分の加算を見送る。情報不足の `unknown` は差とみなさない。分類成功時は追加版の `event_decision` にモデル、ラベル、出典、取得時刻、原本のハッシュを記録する。
- 未設定・通信失敗・拒否・不正な応答では分類を採用せず、予定と前年実績に基づく判定を維持する。分類のために初回版や降水版を書き換えない。降水版が未着などの理由で追加版が出なければ、分類は反映されない。

### 認証と接続試験

[CloudFormation テンプレート](../tools/daily_lambda/daily.yaml) の `OpenAISecretArn` に東京の Secrets Manager のシークレットの完全な ARN を指定する。値は `OPENAI_API_KEY` を持つ JSON またはキー単体。標準の AWS 管理キーを使用する。実行ロールには指定した 1 件の [GetSecretValue](https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_GetSecretValue.html) のみを追加する。パラメーターが空なら権限も設定しない。API キーは Lambda の環境変数、イメージ、台帳、Git に保存しない。

下記は合成告知を 1 件送る明示的な有料接続試験。S3 を操作しない。`classified` と会場 `indoor`・参加形式 `seated` を確認する。通常の `smoke` では外部取得を行わない。シークレットはスタック外で管理するので、短期運用終了時に保管継続の要否を確認する。

```sh
aws lambda invoke --region ap-northeast-1 --function-name toyama-daily-forecast \
  --cli-binary-format raw-in-base64-out --payload '{"action":"event-smoke"}' .artifacts/event-smoke.json
```

2026 年 12 月 14 日、東京の CPU Lambda から合成の演奏会告知を送信し、会場と参加形式の両方が期待値と一致した。実際の BuriKaigi の告知での分類精度と人流補正への効果は未確認。

### 送信せずに設問を確認する

```sh
python3 -m tools.forecast.decider_smoke --requests
```

標準ライブラリだけで、同じ告知と設問を使う [Decisions API](https://developers.openai.com/api/docs/guides/decisions) のリクエスト本文を 1 行 1 件の JSON で標準出力に書く。各行は `gpt-6-luna` に対する 2 個の choice 質問を含む。告知 ID と正解は含めない。このコマンドでは送信しない。比較時は処理時間と正解率に加え、情報不足を正しく不明にできるかを調べる。API の拒否や通信エラーは分類上の不明と区別する。

Stage 1 では [合成テスト](../tools/loop/tests/test_decider_cases.py) が、正解と予測の照合、選択肢の範囲、リクエスト本文の一致を検証する。重みや ML パッケージは不要。

```sh
.venv/bin/python -m pytest -q tools/loop/tests/test_decider_cases.py
```
