# TOYAMA PULSE — 開発セッション引き継ぎ

2026-12-15 夜（JST）更新。次の目標は 2027-01-09 のぶり会議で PULSE と TRAM を来場者が操作できる展示にすること。実装済みの範囲と移行計画は [README](README.md)、技術選定と予算は [ADR 0008](docs/adr/0008-aws-hackathon.md)、実行手順は [AGENTS.md](AGENTS.md) を参照する。

## 日次予測の運用状況

東京の CPU Lambda で翌日・当日・午後の人流予測を Chronos-3 Small に統一した。12 月 14 日に GPU の定期実行と Strands Decider による告知分類を停止した。年次行事は開催予定と前年実績で判定し、OpenAI Decisions API による公開告知の分類は BuriKaigi の翌日追加版に限る。 [モデルの選択条件](docs/forecast-daily.md#翌日版の基準モデル) · [告知分類](docs/forecast-decider.md#日次運用の告知分類) · [PR #67](https://github.com/nuance-sudo/buri-hackathon/pull/67) · [PR #70](https://github.com/nuance-sudo/buri-hackathon/pull/70)

| 時刻（JST） | 処理 |
| --- | --- |
| 01:10、03:10、08:10 | 前日までの人流を取得し、観測日ごとに発行済み予測と照合。新着分があれば当日の残り時間を更新 |
| 12:10 | 朝の気象観測と午後の降水予報で 13〜23 時台の午後版を発行 |
| 21:10、22:10 | 翌日の初回版と降水・雪・行事を含む追加版を順に発行。22:10 は未発行分を再試行 |

- 運用台帳の正本は専用 S3 の `forecast/state.zip`。発行済みの版を保持し、照合結果は別に保存する。ローカルで台帳への書き込みを再開するときは、AWS 側の予定を停止して処理の終了を確認し、S3 の最新版から再開する。 [発行・停止の手順](docs/forecast-daily.md#東京への配備と停止) · [CPU・午後版の手順](docs/forecast-flow.md)
- 12 月 14 日分の前日発行版は Mini のまま保持し、当日版・午後版も確認した。15 日分は Small の非保存試験を終え、S3 の版が変わらないことを確認した。合成告知を使った OpenAI の接続試験も成功した。次は 15 日分の定刻発行を台帳で確認し、15 日朝以降に 14 日分の実測と照合する。 [評価項目](docs/forecast-daily.md) · [#28](https://github.com/nuance-sudo/buri-hackathon/issues/28)
- GPU 用 Step Functions、監視スタック、GPU 専用イメージは撤収済み。最終予測対象日は 2027 年 1 月 9 日、最終照合日は 1 月 12 日。1 月 13 日 01:00 に台帳を退避し予測専用リソースを撤収する設定で、削除を伴わない事前検査は完了。退避と撤収の結果は実行後に確認する。 [運用の終了条件](docs/forecast-flow.md)

## 展示用プレビュー

**12 月 15 日更新**　14 日分の実測を東京のプレビューに反映した。人流と予測は[毎朝 08:40 に更新](docs/aws-preview.md#毎朝の人流更新)する。画面ファイルは従来どおり手動配備する。再配備で `dailyBucket` を省くと自動更新を解除するため注意する。以下は 14 日の配備時点の記録。

12 月 14 日に東京の ToyamaPulsePreview を TypeScript CDK で配備した。画面は Amplify に手動配備し、API Gateway の全 13 経路は Cognito で認証する。Node.js 24 Lambda が DuckDB で非公開 S3 の固定 ZIP 内の Parquet を読み取る。ログイン後に国土地理院の背景地図、富山市 27 地点、路面電車 39 電停を確認済み。 [配備と停止](docs/aws-preview.md) · [PR #71](https://github.com/nuance-sudo/buri-hackathon/pull/71)

人流実測は 12 月 13 日までで、14 日の前日発行版を収録している。6〜13 日は未補正の Small で再計算した「過去検証」として地図に表示し、事前発行分と分けて集計する。プレビューは日次予測とは独立して手動で更新する。12 月 15 日に東京で合成入力を 2 回集計し、試験用 S3 で破損版の拒否と切り戻しを確認して撤収した。固定 ZIP を使う[通信断の再演手順](docs/aws-rehearsal.md)を #15 に引き継ぐ。稼働中のプレビューの切り戻し、PR 別の環境分離、Web Functions との比較、会場端末での通信全断からの再演は引き続き確認する。 [実環境の統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14) · [予測地図 #35](https://github.com/nuance-sudo/buri-hackathon/issues/35) · [PR #68](https://github.com/nuance-sudo/buri-hackathon/pull/68)

## 次に進める作業

[開発ロードマップ](docs/roadmap.html) の 01 と 02 は並行して進める。P0 は展示に向けて先行する作業。事前に発行した予測は、画面と展示の AWS 環境を準備しながら継続して照合する。P1 の結果を P0 の開始条件にしない。最新の状態は [GitHub Issues](https://github.com/nuance-sudo/buri-hackathon/issues) を確認する。

| 優先 | 順序と担当 | 受け渡すもの |
| --- | --- | --- |
| P0 | [#29](https://github.com/nuance-sudo/buri-hackathon/issues/29) → [#26](https://github.com/nuance-sudo/buri-hackathon/issues/26) → [#28](https://github.com/nuance-sudo/buri-hackathon/issues/28) | 日次の自動取得で未着や部分到着を追跡する。Small・前週値・4 週平均と実測がそろった枠で、地点別・先行時間別に照合し、評価件数を展示準備に渡す。 [照合手順](docs/forecast-daily.md) |
| P0 | [#30](https://github.com/nuance-sudo/buri-hackathon/issues/30) と [#31](https://github.com/nuance-sudo/buri-hackathon/issues/31) を並行 | 日次予測で保存した予報の発行時刻と対象時刻を点検する。気象の実測、予報、予定ダイヤ、イベント、祝日を区別し、[#26](https://github.com/nuance-sudo/buri-hackathon/issues/26) に結合する。[#32](https://github.com/nuance-sudo/buri-hackathon/issues/32) [#33](https://github.com/nuance-sudo/buri-hackathon/issues/33) の既存成果は追加実験に使う。 |
| P0 | [#45](https://github.com/nuance-sudo/buri-hackathon/issues/45) と [#48](https://github.com/nuance-sudo/buri-hackathon/issues/48) | 取得台帳、通常 S3 の Parquet、Glue・Athena、配信版の生成。DuckDB の期待値と Emulator の対応操作を別々に検証する。 |
| P0 | [#46](https://github.com/nuance-sudo/buri-hackathon/issues/46) と [#47](https://github.com/nuance-sudo/buri-hackathon/issues/47) → [#14](https://github.com/nuance-sudo/buri-hackathon/issues/14) | API は現行経路と Web Functions を比較。画面は Amplify Gen 3 Basic の適用可否を調べ、PR 別の配信と API の分離を確認する。[#45](https://github.com/nuance-sudo/buri-hackathon/issues/45) [#48](https://github.com/nuance-sudo/buri-hackathon/issues/48) の結果を合わせ、実環境で権限・更新・費用・切戻しを確認する。 |
| P0 | [#15](https://github.com/nuance-sudo/buri-hackathon/issues/15) を準備し [#14](https://github.com/nuance-sudo/buri-hackathon/issues/14) で通し確認 | 12/27 の中間報告に向けてチーム・登録と公開条件を確認する。1/9 の展示は富山駅と総曲輪を選ぶ → 時間帯を動かす → 電車の予定本数と比べる。固定版で通信断の練習も行う。 |
| P1 | [#69](https://github.com/nuance-sudo/buri-hackathon/issues/69) Small の追加検証 | アンサンブルと各補正を同じ評価枠で比較し、WAPE 20% 未満を目指す。未達の場合も改善幅と限界を報告し、日次運用への採用は検証結果を見て別途判断する。 |
| P1 | [#35](https://github.com/nuance-sudo/buri-hackathon/issues/35) [#12](https://github.com/nuance-sudo/buri-hackathon/issues/12) [#13](https://github.com/nuance-sudo/buri-hackathon/issues/13) [#34](https://github.com/nuance-sudo/buri-hackathon/issues/34) | 予測モデル別の指標推移、読み取り専用 AI、イベント差分、降雪時の比較。検証済みの機能だけを展示に加える。 |
| P1 | [#49](https://github.com/nuance-sudo/buri-hackathon/issues/49) [#50](https://github.com/nuance-sudo/buri-hackathon/issues/50) | S3 Tables は人流と予測の 2 表で比較する。AWS Context は合成データで用語定義の効果を調べる。 |
| 保留・終了 | [#36](https://github.com/nuance-sudo/buri-hackathon/issues/36) [#38](https://github.com/nuance-sudo/buri-hackathon/issues/38) [#37](https://github.com/nuance-sudo/buri-hackathon/issues/37) | 空間推計は P2、常時観測交通量は P3。Fabric 専用拡張は見送り。 |

### 再開時の注意

- [#28](https://github.com/nuance-sudo/buri-hackathon/issues/28) の当初目標は 12/11〜1/9 の最大 30 日。実際の前日発行記録を確認し、未発行日を事後予測で補わない。展示には当日までの照合済み件数と未着分を出し、最終照合は 1/10 以降に分ける。
- 初回の過去検証に使ったローカル版は `.artifacts/real-2026-full/` にある。2026-01-01〜12-05 の 27 地点で 9,018 件の CSV を確認した。全地点で欠けた 5 日と終日ゼロは区別する。[集計と照合手順](docs/forecast-data.md) を確認してから差分を取得する。
- [PR #71](https://github.com/nuance-sudo/buri-hackathon/pull/71) では既存ローカル版の取得記録にハッシュの不一致があり、配備対象の Parquet と追加原本、GTFS を個別に確認した。[#29](https://github.com/nuance-sudo/buri-hackathon/issues/29) で元の記録を保ち、#45 への取り込み前に不一致の範囲と原因を確認する。
- 開発中のローカル表示は [27 地点プレビュー](docs/loop-harness.md#富山-27-地点をローカルで確認する) で再現する。プロトタイプ由来の人流は 05〜23 時のみ。日付ごとの欠測もある。24 時間分の実測がそろうとは限らない。
- [#14](https://github.com/nuance-sudo/buri-hackathon/issues/14) と [#28](https://github.com/nuance-sudo/buri-hackathon/issues/28) の旧コメントにある Fabric 容量・認証・OneLake 接続、および Zenn コンテスト投稿は取り下げた。既存の Notebook や `fabric` 形式のファイルは独立照合と過去版の読み取りに使える。旧版に由来不明の気象が混じらないよう [ADR 0005](docs/adr/0005-weather-obsdl-unification.md) を確認する。
- 展示本番の配信と復旧（#14）、Small の定刻発行から実測照合までの実績、Web Functions の採否、PR プレビューでの API 分離、S3 Tables の費用、Context の利用条件は未確認。新規有料リソースは事前承認を得る。まちナビのコード流用は主催者への確認まで保留。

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
