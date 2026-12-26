# 勘ぶり。（KANBURI）

**その勘、データで確かめてみんまい？**

「勘ぶり。」は、富山市の AI カメラ人流（27 地点）と路面電車ダイヤを組み合わせ、街の一日を **見る**・明日の人通りを **予測する**・普段の言葉で **尋ねる** ための Web アプリです。2027 年 1 月 9 日の [BuriKaigi 2027 ハッカソン](https://toyama-eng.connpass.com/event/414926/) に向けて開発しています。

名前は「勘」と街のにぎわい「ぶり」、富山の冬の味覚「寒ブリ」に掛けています。

![勘ぶり。のトップ画面](docs/images/kanburi-entry-1280.png)

| 機能 | できること |
| --- | --- |
| [**1. 見る**](#1-見る--街の一日を早送りする) | 27 地点の通過数と 39 電停の市電ダイヤを 3D 地図で早送りし、普段の同曜日・同時刻と比べる |
| [**2. 予測する**](#2-予測する--明日の人通りを今夜のうちに) | Chronos-3 Small と気象・雪・年次行事の補正で翌日 24 時間を毎日発行し、翌朝 `08:40` に地図へ届ける |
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

学習済み時系列モデル **Chronos-3 Small** を AWS Lambda の CPU コンテナで実行し、過去 28 日間の人流から地点ごとの翌日 24 時間の通過数を予測します。毎晩予測を発行し、翌朝 `08:40`（JST）の更新で地図に届けます。

モデルごとの予測精度と CPU での処理時間を、Zenn の記事「[Chronos-3で富山の人流予測してみた](https://zenn.dev/nuance/articles/kanburi-chronos3-toyama)」で比較しています。

| 設計のポイント | 内容 |
| --- | --- |
| **モデルの統一** | 2026 年 10〜12 月の過去検証で LightGBM 併用版と比較し、Chronos-3 Small の多地点予測＋地点別降水補正で精度を維持しつつ木モデルを外して CPU 運用へ統一 |
| **発行時点の版固定** | 翌日予測は前日 `21:00` 時点で取得済みの履歴と気象予報のみを使用。発行済み予測は上書きせず、実測到着後に別ファイルで照合 |
| **気象・雪の補正** | Open-Meteo（気象庁 MSM）の降水予報・曜日・祝日による多地点予測に地点別降水倍率を掛け、ECMWF IFS と富山アメダスの観測で降雪・積雪も補正 |
| **年次行事の補正** | 山王まつり・北日本新聞納涼花火・おわら風の盆・富山マラソン・BuriKaigi の 5 行事は前年増減の半分を加算し、対象枠では気象補正より優先 |
| **ステアリング検証** | 行事の説明と前年実績を文章でモデルに渡す方式とも比較。4 行事・16 日の過去検証では 4 行事とも前年増減の半分を加える方が MAE が小さかった |

### 富山の人流で 3 方式を比較

収録 27 地点のうち、評価期間に有効な実測のない地点 20 を除いた **26 地点の合計**（40 日・840 時間枠）を 1 時間ずつ比較した結果です。気象補正を加えた Chronos-3 Small で、絶対誤差率の中央値は **16.11% → 11.01%** まで改善しました。

| 予測方法 | 絶対誤差率の中央値 | 誤差率の中央値 |
| --- | ---: | ---: |
| 過去 4 週の同曜日・同時刻平均 | 16.11% | +9.91% |
| Chronos-3 Small（ゼロショット） | 14.32% | +4.82% |
| **Chronos-3 Small（気象補正あり）** | **11.01%** | **+1.59%** |

<details>
<summary>検証条件の詳細（期間・除外枠・算出式）</summary>

- **対象**: 2026 年 11 月 1 日〜12 月 12 日の富山市内 26 地点（全 27 地点のうち地点 20 は評価期間に有効実測なし）。
- **評価枠**: 実測のない 2 日と実測合計がゼロの 120 枠を除いた 40 日・840 時間枠（行事補正は含めない）。
- **算出式**: 各時間枠で `(予測値 − 実測値) ÷ 実測値` を求め、中央値と絶対値の中央値を記載。`＋` は実測より多めに予測する傾向を示します。個々の観測地点では誤差の大きさが異なります。

</details>

### 日次予測の運用サイクル（1 日 6 回＋毎朝 `08:40` 配信）

| 時刻（JST） | 処理内容 |
| --- | --- |
| `01:10`・`03:10`・`08:10` | 前日までの人流実測を取得し、発行済み予測と照合。新着分があれば当日の残り時間を更新 |
| `08:40` | 配信用 Lambda が非公開台帳を検証し、前日実績と発行済み予測を公開版 ZIP へ反映 |
| `12:10` | 朝の気象観測（富山アメダス）と午後の降水予報で当日 13〜23 時台の午後版を発行 |
| `21:10`・`22:10` | 翌日 24 時間の初回版・気象版・行事版を発行（`22:10` は未発行分の再試行） |

詳細: [日次予測と行事補正の条件](docs/forecast-daily.md) · [翌日版と当日午後版の運用](docs/forecast-flow.md) · [地点別の予測評価](docs/forecast-rain.md#small) · [予測ステアリングの検証](https://github.com/nuance-sudo/buri-hackathon/pull/105)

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

### 質問の意図をどう判定するか

入力サポートは端末内での判定が基本です。通常日のログイン時には、原則毎回 AI に判定を依頼する「B · AI」と、端末で判断しきれない場合に依頼する「C · 併用」も選べます。

以下は、開発用の会話地図で質問に答える流れです。

OpenAI Decisions が質問の目的・時刻の関係・集計方法を判定します。**条件が足りないときは確認し、判定が曖昧なときは再判定します。**

```mermaid
flowchart TD
    Q["自由文の質問"] --> D["Decisions"]
    D --> A{"必要な情報が<br/>揃っている？"}

    A -->|不足| Ask["ユーザーに確認"]
    A -->|揃っている| B{"確信度が閾値を超え<br/>原文とも一致？"}

    B -->|はい| Execute["実行計画を確定"]
    B -->|いいえ| LLM["LLMによる再判定"]

    LLM --> C{"矛盾を解消できた？"}
    C -->|はい| Execute
    C -->|いいえ| Ask

    Ask --> Answer["確認への回答"]
    Answer --> A

    style D fill:#dbeafe,stroke:#2563eb,color:#111
    style LLM fill:#fef3c7,stroke:#d97706,color:#111
    style Execute fill:#dcfce7,stroke:#16a34a,color:#111
    style Ask fill:#fce7f3,stroke:#db2777,color:#111
```

図は再判定を有効にした場合の基本の流れです。Amazon Bedrock（Nova 2 Lite）による再判定は、質問の送信ごとに最大 1 回です。

地図や会話から条件を引き継いでも情報が足りない場合、画面に候補があれば、Decisions を通さずに [Bedrock が候補から条件を補います](docs/conversation-routing.md#聞き返す場合の補完)。補った条件は回答に表示します。

実行計画が決まると、ブラウザが地図と同じデータを集計し、回答カードに数値と根拠を表示します。

**合成データで検証中**　人通りの増減理由の分析と出店候補の提案に [Lambda Web Functions と Strands Harness](docs/adr/0008-aws-hackathon.md#会話地図の増減理由と出店提案に-strands-harness-を使う) を使います。通過数が最も多い時間帯は既存の集計で求めます。公開版では国内推論を維持しています。

**評価**　日本語 150 問のうち 50 問で調整し、残る 100 問で「初回に意図を読み取れたか」「正しい回答や必要な聞き返しができたか」を別々に採点します。

詳細: [会話の仕組みと質問例](docs/conversation.md) · [意図判定と再判定](docs/conversation-routing.md) · [意図判定の評価](docs/conversation-eval.md)

---

## 仕組み — 地図と会話で、同じデータを使う

質問のたびに翌日予測を作り直す必要はありません。地図に表示したデータをブラウザが集計するため、回答の数値を地図と見比べられます。

![東京リージョンのAWS構成図。公開データの収集・予測、日次配信、分析API、会話API、認証、画面配信](docs/images/kanburi-aws.png)

[構成図を拡大](docs/images/kanburi-aws.png) · [draw.io で編集する元ファイル](docs/images/kanburi-aws.drawio) · [アイコンのライセンス](docs/images/aws-icons-LICENSE.txt)

| レイヤー | 構成とデータの流れ |
| --- | --- |
| **予測・配信** | EventBridge Scheduler で CPU Lambda を 1 日 6 回起動して非公開 S3 台帳へ保存。毎朝 `08:40` に別 Lambda が検証し、公開用 ZIP へ反映 |
| **地図・分析 API** | AWS Amplify で画面配信、Amazon Cognito（マネージドログイン）で認証。Lambda Web Functions の DuckDB で S3 ZIP 内の Parquet を検索し、通常日の初回取得は 1 GET・gzip 再利用 |
| **会話 API** | 別の Lambda Web Function が OpenAI Decisions v2 を呼び出して意図を判定。条件の補完・再判定・分析ツールの選択には必要に応じて Amazon Bedrock（Nova 2 Lite）を使用。利用回数は DynamoDB で管理 |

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
