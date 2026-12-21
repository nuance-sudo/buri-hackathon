# 勘ぶり。 — 開発セッション引き継ぎ

2026-12-20（JST）に画面の案内を更新。AWS 運用状況は個別に記したものを除き 12 月 15 日夜時点。次の目標は 2027-01-09 のぶり会議で、来場者が一枚の地図で場所と時間を変え、人通りと市電の発車予定を見比べられるようにすること。実装済みの範囲と開発計画は [README](README.md)、技術選定と予算は [ADR 0008](docs/adr/0008-aws-hackathon.md)、実行手順は [AGENTS.md](AGENTS.md) を参照する。

## 2026-12-21 の運用変更

東京の配信先は一般公開版 KanburiPublic と ToyamaPulseEventConversationWeb のみ。分析 API と会話 API は別々の Lambda Web Functions で配信する。分析用の接続先は KanburiPublic の ApiEndpoint。チーム環境と計測専用環境は撤収した。以下のチーム版の記述は当時の記録。日次予測は toyama-daily で継続する。[公開版の再配備](docs/aws-preview.md#自動更新を維持した再配備) では公開版の固定 SHA と日次バケットを必ず指定する。会話地図は VITE_MAP_BOOTSTRAP=true で配信する。

## まず画面を確認する

[ローカルプレビュー](docs/loop-harness.md#富山-27-地点をローカルで確認する)を起動し、日付を URL に付けずに開く。チーム版もログイン後は[会話地図](docs/conversation.md#地図から始める)が開く。右下の「まちの動き」で比較を続け、上部の「都市プロファイル」で地点の内訳を調べる。会話を閉じると履歴と条件が残り、「クリア」で初期状態に戻る。

ローカルの通常起動は固定応答。チーム版の会話には[試験期限と回数制限](docs/conversation.md#チーム限定プレビュー)がある。展示では質問を送信せずに日付・時刻・観測地点を変える手順も確認する。

## 日次予測の運用状況

東京の CPU Lambda で翌日・当日・午後の人流予測を Chronos-3 Small に統一した。12 月 17 日の変更で、降水版は複数地点をまとめて曜日・土日祝・降水予報を与え、午後版は屋根などの補正後の人数をそのまま使う。旧台帳の木モデルは実行しない。[比較と採用理由](docs/adr/0008-aws-hackathon.md#日次予測モデルの統一)を参照。12 月 14 日に GPU の定期実行と Strands Decider による告知分類を停止した。年次行事は開催予定と前年実績で判定し、OpenAI Decisions API による公開告知の分類は BuriKaigi の翌日追加版に限る。 [モデルの選択条件](docs/forecast-daily.md#翌日版の基準モデル) · [告知分類](docs/forecast-decider.md#日次運用の告知分類) · [PR #67](https://github.com/nuance-sudo/buri-hackathon/pull/67) · [PR #70](https://github.com/nuance-sudo/buri-hackathon/pull/70)

| 時刻（JST） | 処理 |
| --- | --- |
| 01:10、03:10、08:10 | 前日までの人流を取得し、観測日ごとに発行済み予測と照合。新着分があれば当日の残り時間を更新 |
| 12:10 | 朝の気象観測と午後の降水予報で 13〜23 時台の午後版を発行 |
| 21:10、22:10 | 翌日の初回版と降水・雪・行事を含む追加版を順に発行。22:10 は未発行分を再試行 |

- 運用台帳の正本は専用 S3 の `forecast/state.zip`。発行済みの版を保持し、照合結果は別に保存する。ローカルで台帳への書き込みを再開するときは、AWS 側の予定を停止して処理の終了を確認し、S3 の最新版から再開する。 [発行・停止の手順](docs/forecast-daily.md#東京への配備と停止) · [CPU・午後版の手順](docs/forecast-flow.md)
- 12 月 14 日分の前日発行版は Mini のまま保持し、当日版・午後版も確認した。15 日分は Small の予測を配信版に収録した。合成告知を使った OpenAI の接続試験も成功した。14 日分は実測と照合し、東京の地図で確認した。 [評価項目](docs/forecast-daily.md) · [#28](https://github.com/nuance-sudo/buri-hackathon/issues/28)
- GPU 用 Step Functions、監視スタック、GPU 専用イメージは撤収済み。最終予測対象日は 2027 年 1 月 9 日、最終照合日は 1 月 12 日。1 月 13 日 01:00 に台帳を退避し予測専用リソースを撤収する設定で、削除を伴わない事前検査は完了。退避と撤収の結果は実行後に確認する。 [運用の終了条件](docs/forecast-flow.md)

## 展示用プレビュー

東京の [チーム限定プレビュー](docs/aws-preview.md) は Amplify に手動配備する。[#46](https://github.com/nuance-sudo/buri-hackathon/issues/46) の[比較結果](docs/web-functions.md)を踏まえ、分析 API は Cognito、API Gateway HTTP API と通常の Lambda を維持する。[会話 API](docs/conversation.md#会話-api-の配備と切り戻し)だけを Lambda Web Functions に移した。[#47](https://github.com/nuance-sudo/buri-hackathon/issues/47) の PR ごとの自動配備は見送った。GitHub Actions はテストのみ実行する。

- **配信データ**　[#29](https://github.com/nuance-sudo/buri-hackathon/issues/29) の過年度分を含め、12 月 15 日の配備時点で 2023-02-25〜2026-12-14 の 1,389 日分を確認。12 月 6〜13 日の過去検証と、14 日の前日発行版（Mini）を区別する。台帳と固定版から専用 Lambda が[毎朝 08:40 に日次版を更新](docs/aws-preview.md#毎朝の人流更新)する。再配備で `dailyBucket` を省くと自動更新が解除される。
- **通常地図の配備記録**　[PR 92](https://github.com/nuance-sudo/buri-hackathon/pull/92) の月別人流を 12 月 15 日に API → 画面の順に配備した。ログイン後に 11 月と 12 月の間で日付を 5 回表示し、地図の人流取得は 2 回だった。配信版の変更時は月別キャッシュを破棄する。切り戻しは画面が先。
- **復旧確認**　[#14](https://github.com/nuance-sudo/buri-hackathon/issues/14) で東京の一時環境を使って合成入力を 2 回集計し、破損版の拒否と切り戻しを確認して撤収した。実測版はローカルで現行 → 旧版 → 現行を確認。稼働中の実測版の切り戻しは未確認。

## 次に進める作業

[開発ロードマップ](docs/roadmap.html) の日程と [GitHub Issues](https://github.com/nuance-sudo/buri-hackathon/issues) の優先度は分けて扱う。

| 優先度 | Issue | 次の確認 |
| --- | --- | --- |
| P0 | [#75](https://github.com/nuance-sudo/buri-hackathon/issues/75) → [#76](https://github.com/nuance-sudo/buri-hackathon/issues/76) | 次の催事で案内係をどこに何時に置くか、商店街や主催者の判断基準を確認する。開催日と普段の通過数・属性別構成比を比較し、分類率と欠測を示す。 |
| P1・日程あり | [#15](https://github.com/nuance-sudo/buri-hackathon/issues/15) | 12/27 の中間報告に向けて公開条件と照合済みの件数を確認。1/9 の展示に向けて、富山駅と総曲輪の人流と電車の予定本数を見比べる [1 分デモ](docs/aws-rehearsal.md#1-分の操作例)を会場端末で確認する。 |
| P1 | [#30](https://github.com/nuance-sudo/buri-hackathon/issues/30)・[#31](https://github.com/nuance-sudo/buri-hackathon/issues/31) → [#26](https://github.com/nuance-sudo/buri-hackathon/issues/26) | 予報、ダイヤ、行事、休日の版を発行時点で結合し、将来の情報が混ざらないことを確認。[#77](https://github.com/nuance-sudo/buri-hackathon/issues/77) は [#76](https://github.com/nuance-sudo/buri-hackathon/issues/76) の品質判定を使う。 |
| P1 | [#35](https://github.com/nuance-sudo/buri-hackathon/issues/35)・[#12](https://github.com/nuance-sudo/buri-hackathon/issues/12) | 前日発行版の精度推移を確認。[会話地図](docs/conversation.md#チーム版での4問連続試験)をチーム版の初期画面に変更し、最新・過去の実測と発行済みの予測に対応。試験枠は Decisions 1,000回、Nova 2 Lite 200回。前週比較・増減率・試食15個・グラフまで実接続で確認した。試験枠の期限は 2026-12-21 08:43（日本時間）。 |
| P2 | [#96](https://github.com/nuance-sudo/buri-hackathon/issues/96) | [東京での実行記録](docs/aws-analytics-real-data.md#東京での実行記録)。[毎朝 09:10 の分析](docs/aws-analytics-real-data.md#日次分析の運用)は 27 地点の直近 11 日間を再集計する。観測日上限は 1/9、起動は 1/12 まで。気象の不足とイベントの収録範囲に注意。 |
| P2・P3 | [#81](https://github.com/nuance-sudo/buri-hackathon/issues/81)・[#36](https://github.com/nuance-sudo/buri-hackathon/issues/36)・[#50](https://github.com/nuance-sudo/buri-hackathon/issues/50)・[#34](https://github.com/nuance-sudo/buri-hackathon/issues/34)・[#38](https://github.com/nuance-sudo/buri-hackathon/issues/38) | 建物の高さ確認、空間推計、用語定義の効果、悪天候時の人流、国道交通量は個別に管理。 |

[#45](https://github.com/nuance-sudo/buri-hackathon/issues/45)・[#46](https://github.com/nuance-sudo/buri-hackathon/issues/46)・[#48](https://github.com/nuance-sudo/buri-hackathon/issues/48) の検証と [#69](https://github.com/nuance-sudo/buri-hackathon/issues/69) の過去検証は完了。[#13](https://github.com/nuance-sudo/buri-hackathon/issues/13) の独立した比較画面と [#49](https://github.com/nuance-sudo/buri-hackathon/issues/49) の S3 Tables は見送った。[#28](https://github.com/nuance-sudo/buri-hackathon/issues/28) は Issue での進捗管理を終了し、日次運用を継続する。

### 再開時の注意

- [#28](https://github.com/nuance-sudo/buri-hackathon/issues/28) の当初目標は 12/11〜1/9 の最大 30 日。実際の前日発行記録を確認し、未発行日を事後予測で補わない。展示には当日までの照合済み件数と未着分を出し、最終照合は 1/10 以降に分ける。
- 初回の過去検証に使ったローカル版は `.artifacts/real-2026-full/` にある。2026-01-01〜12-05 の 27 地点で 9,018 件の CSV を確認した。全地点で欠けた 5 日と終日ゼロは区別する。[集計と照合手順](docs/forecast-data.md) を確認してから差分を取得する。
- [#29](https://github.com/nuance-sudo/buri-hackathon/issues/29) で[取得履歴と原本の照合手順](docs/passages-update.md#過年度の取得結果と再現)を記録した。後から取得した履歴は、前日に使用可能だった入力と区別する。
- 開発中のローカル表示は [27 地点プレビュー](docs/loop-harness.md#富山-27-地点をローカルで確認する) で再現する。プロトタイプ由来の人流は 05〜23 時のみ。日付ごとの欠測もある。24 時間分の実測がそろうとは限らない。
- [#14](https://github.com/nuance-sudo/buri-hackathon/issues/14) と [#28](https://github.com/nuance-sudo/buri-hackathon/issues/28) の旧コメントにある Fabric 容量・認証・OneLake 接続、および Zenn コンテスト投稿は取り下げた。既存の Notebook や `fabric` 形式のファイルは独立照合と過去版の読み取りに使える。旧版に由来不明の気象が混じらないよう [ADR 0005](docs/adr/0005-weather-obsdl-unification.md) を確認する。
- 12 月 16 日 08:40 の初回定刻更新は配備時点で未確認。[確認手順](docs/aws-preview.md#更新確認と復旧)に沿って配信版と前日実測を確認する。新規有料リソースは事前承認を得る。まちナビのコード流用は主催者への確認まで保留。

## 完了済みの作業と証跡

| Issue | 現状と証跡 |
| --- | --- |
| [#1](https://github.com/nuance-sudo/buri-hackathon/issues/1) | 完了。README、ADR、開発手順を整備した。 [PR #16](https://github.com/nuance-sudo/buri-hackathon/pull/16) |
| [#2](https://github.com/nuance-sudo/buri-hackathon/issues/2) | 完了。Emulator 1.0.1046 で S3、Lambda、HTTP API、CDK 生成テンプレートのローカル配備を確認した。公式 Skill v2 の配置と、手順に沿った AWS CLI の疎通も確認した。 [PR #17](https://github.com/nuance-sudo/buri-hackathon/pull/17) · [検証記録](docs/aws-emulator-spike.md#確認結果) |
| [#3](https://github.com/nuance-sudo/buri-hackathon/issues/3) | 完了。合成 fixture のハーネスを導入した。マージ後の CI で通常検証、意図的な失敗の検知、成果物の保存が成功した。 [PR #18](https://github.com/nuance-sudo/buri-hackathon/pull/18) · [CI](https://github.com/nuance-sudo/buri-hackathon/actions/runs/47489579313) |
| [#5](https://github.com/nuance-sudo/buri-hackathon/issues/5) | GTFS 配布元 `api.gtfs-data.jp`（CC0 1.0、2022-06〜2027-03 の履歴）、PLATEAU 富山市未公開、OSM の高さ・階数属性率 6.5% を確認済み。試作での比較を経て MapLibre GL JS の 2D / 2.5D 表示とオフライン構成を採用した。Issue 本文・コメントへの反映は次回作業。 [調査記録](docs/gtfs-map-buildings.md) · [HTML サマリー](docs/gtfs-map-buildings.html) · [ADR 0002](docs/adr/0002-map-rendering-and-visualization.md) · [地図プロトタイプ](docs/map-prototype.html) |
| [#4](https://github.com/nuance-sudo/buri-hackathon/issues/4) | 完了。実 CSV 2 系統（日次静的 CP932 3 スキーマ・`/db/` UTF-8 BOM）、期間 2023-02-25〜2026-12-04、欠損/方向/利用条件を記録し、実サンプルと匿名合成 fixture を分離した。 [調査記録](docs/ai-camera-pedestrian-data.md) · [HTML サマリー](docs/ai-camera-pedestrian-data.html) |
| [#6](https://github.com/nuance-sudo/buri-hackathon/issues/6) | 公式情報で開催を確認した 3 件を選定し、開催日・基準日候補の計 8 日で人流・気象・GTFS を照合した。気象庁を主ソースに採用。 [調査記録](docs/events-weather-data.md) · [HTML サマリー](docs/events-weather-data.html) |
| [#7](https://github.com/nuance-sudo/buri-hackathon/issues/7) | Silver 8・Gold 4 テーブルのレジストリ、ビルダー、DuckDB / Fabric Adapter、契約エクスポートとパリティ CLI を TypeScript に統一した。Fabric 形式の独立出力は #8 の Stage 1 で照合済み。 [データ契約](docs/data-contract.md) · [ADR 0003](docs/adr/0003-data-contract-and-local-adapter.md) · [参照座標](data/reference/README.md) |
| [#8](https://github.com/nuance-sudo/buri-hackathon/issues/8) | Bronze 取得台帳、Silver 8・Gold 4 テーブル、Notebook 4 本、Data Factory 定義、Parquet・GeoJSON 3 層を実装。合成入力の 2 回実行で重複 0、既存 Adapter とのパリティ 4 項目で差分 0。実 Fabric への配備は見送り。 [実行手順](docs/fabric-pipeline.md) |
| [#9](https://github.com/nuance-sudo/buri-hackathon/issues/9) | 分析 API、全 12 テーブルの JSON 配信、再配備なしの版切替、React 一覧を実装。Stage 2 の対象を TypeScript CDK の分析 API スタックに移行した。 [API 契約](docs/api-contract.md) · [ADR 0004](docs/adr/0004-analytics-api-and-s3-snapshot.md) |
| [#10](https://github.com/nuance-sudo/buri-hackathon/issues/10) | MapLibre WebGL 3 層パルス・4 表示モード、既定展開の月切替カレンダー＆イベント開催地ピン、ラベル位置固定、1:1 推移 HUD、250m/500m 集計圏リング＋右ドロワー（#32 MESH＋・#33 Overture POI/道路・2 地点比較・#9 明細表継承）を統合。分析 API 6 経路追加と任意 `extensionTables` 配信、SageMaker 模擬プロキシ E2E、27 地点ローカルプレビューを整備。 [API 契約](docs/api-contract.md) · [プレビューと検証](docs/loop-harness.md#富山-27-地点をローカルで確認する) |
| [#11](https://github.com/nuance-sudo/buri-hackathon/issues/11) | 共用軌道のダイヤ密度グローと系統別カラー、電停別予定本数、ライブ計器、直線距離圏と電車アクセスを統合。3 API 経路と任意の `tramNetwork` を追加し、展示向けに長文注記を整理して出典を右ドロワー「出典」タブへ集約、ポップアップの地図枠内収まりを補正した。プロトタイプ由来プレビューは収録済みの 05〜23 時と GTFS 2 版を使用。 [API 契約](docs/api-contract.md) · [路線形状の出典](data/reference/README.md#富山市内電車の路線形状) |
| [#27](https://github.com/nuance-sudo/buri-hackathon/issues/27) | 基準モデルの初回比較を完了。その後の未補正比較では過去 33 日・26 地点の共通 16,302 枠で MAE が Mini 64.04 人、Small 62.68 人、Base 62.03 人。 [比較条件と採用の根拠](docs/adr/0008-aws-hackathon.md) |
| [#39](https://github.com/nuance-sudo/buri-hackathon/issues/39) | 気象庁の `etrn` 由来データを除外し、8 日分の公式 obsdl CSV 原本と取得証跡に差し替えた。日照の夜間表記差 82 セルを確認し、イベント比較の集計値は一致した。Silver に降雪を追加し、2 行・3 行ヘッダーの数値形式に対応した。 [ADR 0005](docs/adr/0005-weather-obsdl-unification.md) · [日別原本](data/samples/toyama-events-weather/README.md) |

## #32 準静的な人口・施設圏域特徴量

MESH＋公式 ZIP 4 件を取得し、R3〜R7 の 27 地点×250 m／500 m を TypeScript と Fabric 用 Python で実装・ローカル照合済み。既存の発行時刻と地点 ID から使える版を選べる。年齢構成は e-Stat を補完候補として記録した。#27 で定義したモデル E の精度比較と AWS 出力の照合は後続で扱う。 [調査・27 地点の結果](docs/data-mesh-plus.md) · [ADR 0006](docs/adr/0006-static-mesh-population-features.md)

## #33 準静的な都市構造特徴量

Overture の公開 GeoParquet、2021 年度道路交通センサス、令和 6 年度の市営駐車場利用実績を 27 地点に結合した。TypeScript／Fabric 用 Python／ローカル PySpark で 54 行を照合済み。#27 で定義したモデル E 向けに、発行時刻で版を選ぶ左結合を提供した。予測精度への効果は後続の実験で確認する。 [利用条件・カバレッジ・再現手順](docs/data-urban-structure.md) · [ADR 0007](docs/adr/0007-urban-structure-static-features.md)

## 調査先

- ぶり会議: https://toyama-eng.connpass.com/event/414926/
- 既存 machinavi: https://github.com/nuance-sudo/machinavi
  - 以前の調査では Cesium/Resium のビューア・カメラ移動・用途地域 GeoJSON 描画・商圏パネルが実装済み。高岡向けの固定データに依存。動作テスト未実施。
- AWS 展示資料: https://d2908q01vomqb2.cloudfront.net/b3f0c7f6bb763af1be91d9e74eabfeb199dc1f1f/2026/12/03/20261203_japanbuild2026_overview.pdf
- AWS Emulator: https://aws.amazon.com/jp/blogs/news/test-your-applications-against-aws-locally-with-aws-emulator/
- AWS Emulator 公式 Skill: https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-agent.html
- 人流: https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html
- 人流 CSV: https://toyama-ai.com/toyama_aicamera/db/
- 人流研究事例: https://www.city.toyama.lg.jp/business/shokogyo/1010599/1018379.html
- GTFS: https://gtfs-data.jp/（API: `https://api.gtfs-data.jp/v2/feeds?pref=16`、`chitetsu/chitetsushinaidensha`、CC0 1.0。旧 `opendata.pref.toyama.jp` は NXDOMAIN）
- 気象: https://www.data.jma.go.jp/risk/obsdl/
- イベント: https://siminplaza.co.jp/grandplaza/event
- MESH＋（人口・補助データ）: https://www.city.toyama.lg.jp/shisei/machizukuri/1015125/1014857.html
- PLATEAU: https://www.mlit.go.jp/plateau/open-data/
- 建物代替: https://cesium.com/platform/cesium-ion/content/cesium-osm-buildings/ / https://docs.overturemaps.org/guides/buildings/
