# 勘ぶり。資料の目的別索引

[一般公開版を開く](https://preview.d3a2i9bda9s18u.amplifyapp.com/) · [BuriKaigi 2027 発表スライド（HTML）](kanburi.html) · [展示の1分デモ](aws-rehearsal.md#1-分の操作例)

発表スライドは HTML を保存してブラウザで開きます。`N` キーで発表者ノートを別ウィンドウに開き、手元の画面に移してから、投影するスライドを `F` キーで全画面表示します。ノートの「開始」で5分の計測が始まります。どちらの画面でも左右の矢印キーでページを送れます。

| 目的 | 資料 |
| --- | --- |
| まず読む | [勘ぶり。（KANBURI）の概要](../README.md) · [開発セッションの引き継ぎ](../HANDOFF.md) |
| 方針を決めた記録 | [ぶり会議に向けた AWS 分析基盤と展示の範囲](adr/0008-aws-hackathon.md) · [一般公開とぶり会議当日のアクセス](adr/0009-public-access.md) |
| 公開運用 | [公開版の再配備と日次更新](aws-preview.md) · [配信版の確認と復旧](aws-preview.md#更新確認と復旧) |
| 日次予測 | [翌日予測の発行と、実測到着後の評価](forecast-daily.md) · [翌日版と当日午後版の運用](forecast-flow.md) |
| 会話 | [「まちの動き」で場所と時間を絞る](conversation.md) · [一般操作の検証（generated）](conversation-eval.md#会話地図で目的を達成できるか) · [会話テスト一覧](conversation-test-cases.md) |
| データ | [Lakehouse データ契約](data-contract.md) · [分析 API と配信スナップショット](api-contract.md) · [人流予測に使えるデータと残作業](forecast-data.md) · [イベントの日別開催時刻（設計案）](adr/0014-event-hours.md) |
| 開発 | [開発手順](../AGENTS.md) · [Loop Engineering の検証フロー](loop-harness.md) |
| 検証記録 | [DuckDB での比較と公開版の実測](duckdb-web-test.md) · [旧構成の合成 JSON 試験](web-functions.md) · [人流の過去検証](forecast-backtest.md) |
