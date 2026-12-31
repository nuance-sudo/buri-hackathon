# 勘ぶり。（KANBURI）

**その勘、データで確かめてみんまい？**

「勘ぶり。」は、富山市の AI カメラ人流（27 地点）と路面電車ダイヤを組み合わせ、街の一日を **見る**・明日の人通りを **予測する**・普段の言葉で **尋ねる** ための Web アプリです。2027 年 1 月 9 日の [BuriKaigi 2027 ハッカソン](https://toyama-eng.connpass.com/event/414926/) に向けて開発しています。

名前は「勘」と街のにぎわい「ぶり」、富山の冬の味覚「寒ブリ」に掛けています。

![勘ぶり。のトップ画面](docs/images/kanburi-entry-1280.png)

| 機能 | できること |
| --- | --- |
| [**1. 見る**](#1-見る--街の一日を早送りする) | 27 地点の通過数と 39 電停の市電ダイヤを 3D 地図で早送りし、普段の同曜日・同時刻と比べる |
| [**2. 予測する**](#2-予測する--明日の人通りを今夜のうちに) | Chronos-3 Small と天気予報で翌日 24 時間の人通りを予測し、翌朝 `08:40` に地図へ届ける |
| [**3. 尋ねる**](#3-尋ねる--質問に合わせて地図とグラフが変わる) | 質問を入力するだけで日付・時間帯・地点が反映され、地図とグラフで人通りを比べられる |

[開発のきっかけ](#開発のきっかけ) · [仕組み](#仕組み--地図と会話で同じデータを使う) · [技術スタック](#技術スタック) · [ローカルで試す](#ローカルで試す) · [データと出典](#データと出典) · [開発資料](#開発資料)

---

## 開発のきっかけ

富山市は、AI カメラで集計した時間ごとの通過数と推定年代・性別を公開しています。「勘ぶり。」では富山駅周辺 13 地点、総曲輪・西町周辺 14 地点の計 27 地点を収録し、街を歩くように時刻を動かしながら確かめられる地図にしました。

出店候補地の比較、店舗の仕込み量の調整、イベント時の人員配置への活用を想定しています。地域の事業者や市職員への聞き取りを通じて、どの情報が判断に役立つかを確かめます。

詳細: [企画・ペルソナ・困りごと](docs/personas-and-use-cases.md)

---

## 1. 見る — 街の一日を早送りする

地図下の再生ボタンを押すと、富山駅から総曲輪・西町までの人通りと市電の動きが時間に沿って変化します。気になる時刻で止めると、時間ごとの通過数、39 電停の予定発車数、普段の同曜日・同時刻との違いを確認できます。

![人通りと市電が変化する富山の3D地図](docs/images/kanburi-day.gif)

*富山市 AI カメラ人流データ、富山地方鉄道 GTFS、© OpenStreetMap contributors を加工。歩行者の移動は通過数によるシミュレーション、市電は予定ダイヤに基づく表示です。建物の高さには推定を含みます。個人の移動経路は追跡していません。*

詳細: [3D 表示の仕組み](docs/pulse-buildings.md) · [属性と普段の人流を比べる](docs/pulse-attributes.md)

---

## 2. 予測する — 明日の人通りを、今夜のうちに

過去 28 日間の人流から、**Chronos-3 Small** が地点ごとに翌日 24 時間の通過数を予測します。毎晩予測し、翌朝 8:40 に地図を更新します。

**MAE** は 1 地点・1 時間あたりの平均絶対誤差、**WAPE** は絶対誤差の合計を実測の合計で割った割合です。どちらも小さいほど高精度です。

### 天気予報を使うと、どれくらい変わる？

2026 年 11 月 1 日〜12 月 5 日の同じ 14,820 枠（5〜23 時台）で比較しました。天気予報を使う方式では、複数地点の人流と曜日・祝日も考慮し、降水量に応じて地点ごとに補正します。

| 予測方法 | MAE（人） | WAPE |
| --- | ---: | ---: |
| 直近 4 週の同じ曜日・時刻の平均 | 69.52 | 29.48% |
| Chronos-3 Small 単体 | 61.23 | 25.97% |
| Chronos-3 Small ＋ 降水予報・地点別補正 | **約 52.9** | **22.43%** |

天気予報を使った行の MAE は、[同じ評価枠の Small 単体の結果](docs/forecast-rain.md#small)と[補正後の WAPE](docs/adr/0008-aws-hackathon.md#日次予測モデルの統一)から逆算した概算です。

[予測と配信の流れ](docs/forecast-flow.md) · [Chronos-3 で富山の人流予測をしてみた（Zenn）](https://zenn.dev/nuance/articles/kanburi-chronos3-toyama)

---

## 3. 尋ねる — 質問に合わせて地図とグラフが変わる

> 12月18日の夕方、マルート前と地下道南口ってどっちが人多い？

「まちの動き」の[入力サポート](docs/conversation.md#入力サポートを試す)では、書きかけの質問に合わせて画面が変わります（**Generative UI**）。「夕方」で時間帯が 16〜18 時台になり、「マルート前と」で比較欄が開きます。続けて質問を打ち終えると、地図とグラフに結果が表示されます。候補の選択も Enter キーも不要です。

![12月18日の夕方、マルート前と地下道南口ってどっちが人多い？ と入力すると、カレンダー、時間帯、2地点の比較欄が順に現れ、地図と時間別グラフが切り替わる](docs/images/kanburi-ask.gif)

2026 年 12 月 18 日の 16〜18 時台は、**マルート前が 1,641 件多い**という結果でした。延べ通過数はマルート前が 2,154 件、地下道南口が 513 件です。

*富山市 AI カメラ人流データ（[マルート前の CSV](https://toyama-ai.com/toyama_aicamera/csv/09/2026/12/09_20261218.csv)・[地下道南口の CSV](https://toyama-ai.com/toyama_aicamera/csv/08/2026/12/08_20261218.csv)）を加工。© OpenStreetMap contributors。*

<details>
<summary>スマホで入力途中と結果の画面を見る</summary>

| 「夕方」で時間帯が決まる | 2 地点の通過数が並ぶ | 入力後に地図とグラフが変わる |
| --- | --- | --- |
| ![12月18日の夕方まで入力すると、18日と16〜18時台が反映される](docs/images/kanburi-ask-time.png) | ![マルート前と地下道南口まで入力すると、比較欄に2地点の通過数が並ぶ](docs/images/kanburi-ask-places.png) | ![質問を入力し終えると、地図上の2地点と時間別グラフに比較結果が表示される](docs/images/kanburi-ask-result.png) |

</details>

### 質問から地図の更新まで

**まず端末で質問を読み取り、判断が難しいときだけ OpenAI Decisions に判定を依頼します。** 地点や時間帯が足りないときは、画面に出た候補から選べます。

```mermaid
flowchart TD
    Q["質問を入力"] --> R["端末で条件を読み取る"]
    R -->|条件がそろう| C["条件を確定"]
    R -->|判断が難しい| D["OpenAI Decisions で判定"]
    D -->|条件がそろう| C
    D -->|条件が足りない| A["画面で候補を選ぶ"]
    A --> C
    C --> S["ブラウザで通過数を集計"]
    S --> M["地図とグラフを更新"]
    M -->|条件を引き継ぐ| Q
```

地図とグラフは同じ条件を共有します（**Shared State**）。上の例で「前日と比較」を押すと、マルート前と地下道南口、16〜18 時台という条件を保ったまま、12 月 17 日と 18 日を比べられます。

- **AI への送信**　通常日のログイン時に限り、判定が必要な入力文と表示の種類を自動送信します。ゲストやイベント当日は端末で処理します。
- **追加分析**　Responses API を使う追加分析は休止中です。追加分析が必要なときは、地図を変えずに案内を表示します。

[入力サポートの使い方](docs/conversation.md#入力サポートを試す) · [判定の評価方法](docs/conversation-eval.md)

---

## 仕組み — 地図と会話で、同じデータを使う

質問のたびに翌日予測を作り直す必要はありません。地図に表示したデータをブラウザが集計するため、回答の数値を地図と見比べられます。

![勘ぶり。の AWS 構成図。Grok Bot が X と Web で収集した告知を MCP で受け付け、S3 の保存通知で Lambda が集計する。ブラウザは AWS WAF を設定した CloudFront 経由で分析 API と会話 API に接続する](docs/images/kanburi-aws.png)

[構成図を拡大](docs/images/kanburi-aws.png) · [draw.io で編集する元ファイル](docs/images/kanburi-aws.drawio) · [アイコンのライセンス](docs/images/aws-icons-LICENSE.txt)

| レイヤー | 構成とデータの流れ |
| --- | --- |
| **予測・配信** | EventBridge Scheduler で CPU Lambda を 1 日 6 回起動して実績・予測を S3 に保存。毎朝 `08:40` に別 Lambda が検証し、配信用 ZIP へ反映 |
| **イベント収集** | Grok Bot が毎日 8 時・19 時に X と Web のイベント告知を収集し、MCP 経由でイベント用の S3 バケットに保存。Lambda が重複を整理し、人流・予測の ZIP と同じ配信用バケットに地図用 JSON を保存。地図とカレンダーは初回と 15 分ごとに分析 API からイベントを取得 |
| **地図・分析 API** | AWS Amplify で画面配信、Amazon Cognito（マネージドログイン）で認証。分析・会話の両 API には AWS WAF を設定した Amazon CloudFront 経由で接続。Lambda Web Functions の DuckDB で S3 ZIP 内の Parquet を検索し、通常日の初回取得は 1 GET・gzip 再利用 |
| **会話 API** | 入力サポートで判定が必要なときに Lambda Web Function が OpenAI Decisions v2 を呼び出す。利用回数は DynamoDB で管理。開発用の[会話地図](docs/conversation-routing.md)では Amazon Bedrock（Nova 2 Lite）も使用 |

詳細: [公開版の配信と運用](docs/aws-preview.md) · [設計方針](docs/adr/0008-aws-hackathon.md) · [Web Functions の性能比較](docs/duckdb-web-test.md)

## 技術スタック

| 領域 | 主な技術 |
| --- | --- |
| **フロントエンド・地図** | React 19、TypeScript 5.9、Vite 7、MapLibre GL JS 6（3D 建物・市電） |
| **分析 API・データ処理** | Node.js 24、AWS Lambda Web Functions、DuckDB（`@duckdb/node-api`）、Zod |
| **人流予測（ML）** | Amazon Chronos-3 Small（CPU Lambda コンテナ）、Python 3.12 / PyTorch |
| **会話判定・分析 AI** | OpenAI Decisions API、Amazon Bedrock Converse（Nova 2 Lite）、Amazon DynamoDB |
| **クラウド基盤・認証** | AWS Amplify、Amazon Cognito（マネージドログイン）、Amazon S3、Amazon EventBridge Scheduler、AWS CDK（TypeScript） |
| **検証・テスト** | Vitest、pytest、Playwright、AWS Emulator（ローカル Stage 2 検証） |

## 次の一歩 — 富山のお店で試したい

「勘ぶり。」が予測するのは観測地点の延べ通過数です。今後は地域のお店と協力し、人通りの予測と店舗の販売実績を組み合わせて仕込み量を調整したときに、売り切れや食材ロスがどう変わるかを検証します。

---

## ローカルで試す

Linux または macOS で、Node.js 24、Python 3.12（venv・pip）、npm、GNU Make を用意します。

```sh
git clone https://github.com/nuance-sudo/buri-hackathon.git
cd buri-hackathon
make setup
npm run preview:toyama
```

起動後にブラウザで `http://127.0.0.1:4174/?assist=1` を開くと、動画と同じ入力サポートを試せます。動画の収録時には 12 月 18 日の実測を追加で読み込みました。リポジトリ付属のデータで試す場合は、質問の日付を「12月5日」に替えてください。

`http://127.0.0.1:4174/` では開発用の会話地図が開き、通常のローカル起動では質問の判定は固定応答です。予測の表示には[予測データの指定](docs/loop-harness.md#人流と路面電車の地図で予測を見る)が必要です。開発時の検証には `make verify` を使います。

## データと出典

| データ | 出典・利用条件 |
| --- | --- |
| **人流** | [富山市 AI カメラ人流データ](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html)（定点カメラの延べ通過数） |
| **市電** | [富山地方鉄道 市内電車 GTFS](data/reference/README.md#富山市内電車の路線形状)（CC0 1.0、予定ダイヤ） |
| **気象** | [気象庁の観測値](https://www.data.jma.go.jp/risk/obsdl/)・[Open-Meteo の予報](https://open-meteo.com/en/docs/single-runs-api)（JMA・ECMWF、[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）を加工 |
| **イベント** | [市・主催者の公表日程](docs/events-weather-data.md)（出典付きで記録） |
| **地図・街並み** | [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)、富山市の資料、[国土地理院の地図・空中写真](https://maps.gsi.go.jp/development/ichiran.html)を加工 |

## 開発資料

[目的別の資料一覧](docs/README.md)

- **開発・検証**: [開発手順](AGENTS.md) · [ローカル検証](docs/loop-harness.md)
- **設計・契約**: [設計方針](docs/adr/0008-aws-hackathon.md) · [公開範囲と利用条件](docs/adr/0009-public-access.md) · [データ契約](docs/data-contract.md)
- **進捗・管理**: [進捗・引き継ぎ](HANDOFF.md) · [GitHub Issues](https://github.com/nuance-sudo/buri-hackathon/issues)
