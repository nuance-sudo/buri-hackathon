# 勘ぶり。（KANBURI）

**その勘、データで確かめてみんまい？**

「勘ぶり。」は、富山駅から総曲輪・西町までの人通りと路面電車の発車予定を、ひとつの地図で調べられる Web アプリです。出店を考える人、店長、市職員が、地図に質問を重ねて下見や調査の候補を絞れます。

出店場所や時間を選ぶときの「勘」と、街のにぎわいぶりや時間帯による変わりぶりを表す「ぶり」。この二つを、富山の冬の味覚「寒ブリ」に掛けました。

「お昼なら駅前がいいかも」と思ったら、地図に話しかけて人通りを比べてみてください。

富山の都市データを地域の共有財産にすることを目指し、2027 年 1 月 9 日の [BuriKaigi 2027 ハッカソン](https://toyama-eng.connpass.com/event/414926/) に向けて開発しています。

![最新の実測日を開いた地図。上部に日付と都市プロファイル、下部に時刻のスライダー、地図右下に「まちの動き」がある](docs/images/conversation-minimized.png)

*富山市 AI カメラ人流データと © OpenStreetMap contributors の建物・道路を加工。歩行者と車両の動きは通過数と予定ダイヤに基づくシミュレーションです。建物の高さには推定を含みます。[3D 表示の仕組み](docs/pulse-buildings.md)*

## 一般公開版を試す

[一般公開版](https://preview.d3a2i9bda9s18u.amplifyapp.com/) はメールアドレスで登録してログインします。通常日の AI への質問は 1 人 1 日 30 回までです。2027 年 1 月 9 日（日本時間）はゲストでも利用できます。[利用条件と全体の上限](docs/adr/0009-public-access.md) を確認し、質問に個人情報や実測値を入力しないでください。

## 1 時間だけ出店するなら？

会話地図を開くと、最新の実測日が表示されます。画面上部で **2026 年 6 月 13 日** の「実測」を選び、地図右下の **「まちの動き」** を開いて、次の 2 問を順に送ってみてください。

> 富山駅と総曲輪を12〜14時台の合計で比較

この質問で比べるのは、富山駅のマルート前と総曲輪フェリオ北西側の 2 地点です。収録例では、3 時間の延べ通過数はマルート前が 2,232 件、総曲輪フェリオが 2,476 件。総曲輪のほうが 244 件多くなります。

> 1時間だけ出店するならどこで何時？

地点と時間帯を引き継いで、今度は 1 時間ごとに比べます。最多は **マルート前の 14 時台で 895 件**。この結果をもとに、次の下見では 14 時台のマルート前で、通行者が足を止めやすい場所を探せます。

![6 月 13 日 14 時台の地図と「まちの動き」の回答。マルート前は 895 件、総曲輪フェリオは 842 件。富山市 AI カメラ人流データを加工、建物・道路は © OpenStreetMap contributors](docs/images/conversation-pop-up.png)

入力中は候補だけが表示され、送信するか候補を選ぶと地図が変わります。回答の「根拠と集計条件」で対象を確認できます。「まちの動き」を閉じても会話は残ります。「クリア」を押すと会話が消え、地図は最新の実測日の 11 時台に戻ります。[会話の仕組みと質問例](docs/conversation.md)

## 地図で確かめられること

| 調べたいこと | 操作とデータの見方 |
| --- | --- |
| いつ人通りが増えるか | 下部のスライダーや再生ボタンで時刻を変え、カメラ 27 地点の変化を追えます。同じ人が複数回通るとその都度数えます。来店人数や売上は分かりません。 |
| 普段とどう違うか | 上部の「都市プロファイル」（スマホでは「詳細」）を開き、「通行者」で直近 4 週の同曜日・同時間帯と比べます。属性を収録した実測では推定年代と性別を別々に確認できます。 |
| 市電は何本あるか | 市内電車 39 電停の発車予定を収録しています。地図で電停を選ぶと、その時間帯の予定を確認できます。運行実績や乗客数は分かりません。 |
| 翌日の人通りはどうか | 発行済みの予測がある日を選び、上部で「予測」を表示します。Chronos-3 Small で地点ごとに 1 時間単位の総通過数を予測します。年代別・性別の予測や過去検証の数値は会話地図に表示しません。 |

## ローカルで試す

Linux または macOS で、Node.js 24、Python 3.12（venv・pip）、npm、GNU Make を用意します。

```sh
git clone https://github.com/nuance-sudo/buri-hackathon.git
cd buri-hackathon
make setup
npm run preview:toyama
```

[会話地図を開く](http://127.0.0.1:4174/)と、上の例を試せます。通常のローカル起動では質問の判定に固定応答を使い、外部モデルを呼びません。予測の表示には[予測データの指定](docs/loop-harness.md#人流と路面電車の地図で予測を見る)が必要です。

ローカルでは、[日付を URL で指定した通常地図](http://127.0.0.1:4174/?date=2026-05-01&hour=8)も開けます。[催事と普段の 2 地点比較](docs/pulse-attributes.md)や[予測と実測の差の表示例（過去検証）](docs/images/forecast-backtest.png)はこちらの画面です。開発時の検証には `make verify` を使います。

## 仕組み

人流・市電ダイヤ・気象・イベントの公開データを収集・整形し、集計と翌日の人流予測に使います。地図と会話は同じ分析 API のデータを使います。質問に応じて表示や計算方法を選び、ブラウザで集計した結果を地図や表に反映します。分析と会話にはそれぞれ Lambda Web Functions を使います。

```mermaid
flowchart LR
  A[日次予測・実績照合] --> B[非公開の台帳]
  B --> C[毎朝 08:40 更新]
  C --> D[S3 の日次 ZIP]
  D --> E[分析 API / DuckDB]
  E --> F[会話地図]
  F <--> G[会話 API]
```

<details>
<summary>移行前の構成図と集計の検証記録</summary>


![「勘ぶり。」の AWS 構成図。画面・分析 API・人流予測・データ更新と、点線枠の分析検証構成](docs/images/aws-preview-architecture.png)

*点線枠の分析構成では、既存の日次台帳を使って[実データの集計と更新](docs/aws-analytics-real-data.md#東京での実行記録)を検証しました。[日次分析](docs/aws-analytics-real-data.md#日次分析の運用)は毎朝 09:10 に直近 11 日間の 27 地点を更新します。*

</details>

[配信と運用](docs/aws-preview.md) · [予測の仕組み](docs/forecast-flow.md) · [予測の評価結果](docs/forecast-rain.md#small)

## データと出典

- **人流**　[富山市 AI カメラ人流データ](https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html)。定点カメラで数えた延べ通過数です。
- **市電**　[富山地方鉄道 市内電車 GTFS](data/reference/README.md#富山市内電車の路線形状)（CC0 1.0）。予定ダイヤを使用しています。
- **気象**　[気象庁の観測値](https://www.data.jma.go.jp/risk/obsdl/)と [Open-Meteo の予報](https://open-meteo.com/en/docs/single-runs-api)（JMA・ECMWF、[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）を加工して使用しています。
- **イベント**　[市・主催者の公表日程](docs/events-weather-data.md)を出典付きで記録しています。
- **地図・街並み**　[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) の建物・道路、富山市の資料、[国土地理院の地図・空中写真](https://maps.gsi.go.jp/development/ichiran.html)を加工して使用しています。

## 開発資料

[目的別の資料一覧](docs/README.md)

- [企画・ペルソナ・困りごと](docs/personas-and-use-cases.md)
- [開発手順](AGENTS.md) · [ローカル検証](docs/loop-harness.md)
- [設計方針](docs/adr/0008-aws-hackathon.md) · [データ契約](docs/data-contract.md)
- [進捗・引き継ぎ](HANDOFF.md) · [GitHub Issues](https://github.com/nuance-sudo/buri-hackathon/issues)
