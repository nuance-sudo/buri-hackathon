# ADR 0008 ぶり会議に向けた AWS 分析基盤と展示の範囲

2026-12-11 採用。対象は開発方針と移行順序。配備状況と着手順は [引き継ぎ](../../HANDOFF.md)、実環境の受入は [#14](https://github.com/nuance-sudo/buri-hackathon/issues/14) で管理する。

## 判断の背景

個人アカウントでの Microsoft Fabric 登録が難しく、容量・認証の準備に展示と予測の時間を割けない。2027-01-09 の [BuriKaigi 2027](https://toyama-eng.connpass.com/event/414926/) に集中し、Zenn Fabric コンテストへの応募、実 Fabric 連携、[OneLake 拡張 #37](https://github.com/nuance-sudo/buri-hackathon/issues/37) を見送る。来場者が富山駅と総曲輪の通行量と電車の予定本数を自分で見比べられることを展示の最低条件とする。

[ADR 0001](0001-project-foundation.md) の責務、[0003](0003-data-contract-and-local-adapter.md)・[0004](0004-analytics-api-and-s3-snapshot.md) の配信元、[0005](0005-weather-obsdl-unification.md)〜[0007](0007-urban-structure-static-features.md) の実 Fabric への引き渡しを更新する。ライセンス確認、obsdl、発行時点での版選択、地図の解釈、欠測とゼロの区別は維持する。旧 Notebook・SQL・Adapter は比較用に残す。既存の独立実装の照合は Stage 1 に残り、クラウドの Fabric アカウントは不要。

## 基本構成と移行順

| 境界 | 方針と検証 |
| --- | --- |
| 収集 | [#45](https://github.com/nuance-sudo/buri-hackathon/issues/45) で EventBridge Scheduler と通常の Lambda を日次増分に使う。初回の大量取得は分割・再開できるようにし、版・取得日時・出典・利用条件・ハッシュと原本を非公開 S3 の Bronze に保存する。遅着と訂正は履歴を残す。 |
| 集計 | TypeScript で正規化した Silver を通常の S3 に Parquet で置く。Glue Data Catalog に登録し、Athena SQL で Gold を生成する。JST 日付・時刻と UTC 時点の変換、型、行数、キー、値、品質、出典を DuckDB の同一入力と照合する。既存の [契約](../data-contract.md) に沿って Silver 8 表・Gold 4 表と GeoJSON 3 層を再現する。 |
| 配信 | 地図操作ごとの Athena 呼び出しを避ける。分析用データと [配信用 JSON](../api-contract.md) を分け、版ごとに全ファイルとマニフェストを検証してから `snapshots/current.json` を最後に更新する。失敗時は現行版を維持し、復旧は前の検証済み版に戻す。 |
| 画面 | [#47](https://github.com/nuance-sudo/buri-hackathon/issues/47) は Amplify Gen 3 Basic を第一選択とし、既存 React / Vite を静的配信する。Git 連携で PR 専用 URL を作る。Next.js 移行、PostgreSQL、サインイン追加は前提にしない。 |
| API | 現行の CDK は API Gateway HTTP API と Lambda。[#46](https://github.com/nuance-sudo/buri-hackathon/issues/46) は Lambda Web Functions で共通ルーターと S3 Repository を使い、12 経路、初回と再訪、同時実行、メモリ、権限、費用を比較する。現行の全件展開は実データ量で測る。互換性と予算が確認できたら切り替える。2026-12-14 に現行経路を Node.js 24 に更新し、東京で共通 12 経路と実測版の追加経路 `GET /forecast` を確認した。 |

2026-12-15 に [東京での Web Functions 比較](../web-functions.md#東京での比較結果) を実施し、API Gateway HTTP API と Lambda の継続を決めた。共通 12 経路は合成版で一致した。東京では 5 月分の初回応答が Web Functions で短くなった一方、IamAuth は許可 Origin の事前確認にも 403 を返し、年内分の追加試験では再訪 5 件中 4 件が 503 になった。過年度を含む単一 JSON の全件展開には両方式とも失敗した。チームの実測版は Cognito JWT、DuckDB と Parquet、予測経路を維持する。再検討にはブラウザーからの利用者別認可と、大きな表を一括展開しない構成での安定性の確認が必要である。

候補の試験で異常があればエンドポイントを直前の検証済みリビジョンに 100% 戻す。データは別に `SNAPSHOT_VERSION` で旧版に固定する。画面を試験用に切り替えた場合は `VITE_API_ORIGIN` を既存の API Gateway に戻して再ビルドし、認証、版ヘッダー、予測を確認する。

PR ごとのプレビューはチーム向けとし、外部 fork の自動配備を避ける。画面は `VITE_API_ORIGIN` で接続を分け、API は明示的な Origin と認証を別々に検証する。PR の URL 発行だけでは AWS 側の API やデータは分離されない。テスト用の読み取り権限と固定版の合成データを使う。API 変更のある PR は候補の API とも照合する。ブラウザのビルド変数に鍵を入れない。終了時は URL と一時リソースの残存を確認する。

2026-12-14 に [チーム限定のプレビュー](../aws-preview.md) を Cognito Lite の個人別ログインに変更した。共有コードでは利用者単位で停止できず、画面と API に二度入力が必要だった。管理者だけがユーザーを作成し、Cognito の認可コードフローと PKCE、API Gateway の JWT オーソライザー、専用の読み取りスコープを使う。静的ファイルは公開し、分析データの読み取りを認証で制限する。展示本番の認証方式と PR 別の環境分離は未決定。

同日、チームの固定プレビューに限り、ローカルの 27 地点の実測と 39 電停の予定を配信する。通年の全表を JSON として毎回展開すると Lambda のメモリを圧迫する。そこで画面の参照表を Parquet のまま専用 S3 に置き、Linux x64 の DuckDB とローカル共通の問い合わせを使う。カレンダー用の日別集計と検証済みの予測表示データだけは事前に作る。CDK で ZIP の SHA-256 と読み取り先を固定し、旧版への切り戻しを可能にする。API から日次予測の台帳には接続しない。PR ごとの環境や CI に実測を持ち込まない。

2026-12-15 追記。#14 の固定 ZIP では日次照合後も 12 月 14 日が未着のままだった。チーム限定プレビューに[毎朝の更新](../aws-preview.md#毎朝の人流更新)を加える。予測ジョブに配信権限を持たせず、専用 Lambda で台帳を読み取り、検証後に版管理された単一 ZIP を条件付きで置換する。API は固定 ZIP と日次 ZIP だけを読み、旧版に戻せる。予測と実測を同じ応答版に保ち、更新の失敗を予測の発行から切り離す。

12 月 6〜13 日は前日発行版がないため、プレビューを作る際に限り過去検証を追加する。対象日の 2 日前までの 28 日間を使い、推論後に当日の実測を照合する。後日訂正された入力が含まれ得るため、再計算時刻を記録し、カレンダー、地図、精度表で事前発行と区別する。発行済みの日付と重なる指定は拒否する。

[月別の人流取得](../api-contract.md#地図の人流を月単位で読む) では既存の API Gateway と Cognito を維持する。日付選択のたびに 27 地点の全項目を送ると、同じ月を見比べる際の通信が増える。そこで DuckDB で指定した月の地図用の列を抽出し、画面で最大 3 か月分を再利用する。最初の 1 日だけなら圧縮後の送信量が増えるため、カレンダーに表示した月と実際に必要な月だけを読む。毎朝の台帳更新では過去の値も訂正され得る。月別の版がないため、配信版が変わったら全キャッシュを無効化し、表示する月から読み直す。

## 予測と任意機能

2026-12-11 に [既存の人流原本と取得記録](../forecast-data.md) を照合した。27 地点の履歴があるため、過年度の追加と並行して過去検証を始める。一括取得では各日の予測時点に公開済みだった値を確定できない。事前予測には取得時刻で選べる入力版が必要なため、日次更新と予報の保存も同時に進める。

- [#26](https://github.com/nuance-sudo/buri-hackathon/issues/26) で発行時点までに取得したデータだけを結合する。対象時刻の実測天候を予報の代用にしない。27 地点×翌日 24 時間を目標とし、観測可能時間と有効件数を併記する。
- [#27](https://github.com/nuance-sudo/buri-hackathon/issues/27) は前週値と直近 4 週の同曜日・同時刻平均を基準とし、過去人流ラグ、Chronos-3 Mini のローカル CPU 推論を比較する。時系列分割・同一発行条件と評価集合で MAE、WAPE（実測合計ゼロは未定義）、カバレッジ、時間、メモリを記録する。基準モデルとの[初回比較](../forecast-backtest.md)は完了した。Small のアンサンブルと各補正の効果は [#69](https://github.com/nuance-sudo/buri-hackathon/issues/69) の過去検証で比較する。
- [#28](https://github.com/nuance-sudo/buri-hackathon/issues/28) は東京で短期運用を開始した。前日中に発行し、地点・対象時刻・発行時刻・モデル版・入力版を保存する。発行済み予測は上書きせず、照合結果と集計を別に保つ。実績日数のみを報告し、過去検証は別に示す。
- 2026-12-13 に検討した GPU での Base 優先運用を、12 月 14 日に取りやめた。11 月 1 日〜12 月 5 日の過去検証で、05〜23 時台の有効な 33 日 × 26 地点、16,302 枠を比較した。MAE / WAPE は Mini 64.04 人 / 26.85%、Small 62.68 人 / 26.28%、Base 62.03 人 / 26.01%。Small は Mini より MAE が 2.13% 低く、26 地点中 20 地点、33 日中 22 日で改善した。同じ 28 日分を入力した CPU・float32 の未補正比較であり、補正後の運用成績とは分けて扱う。
- 12 月 14 日の定刻実行では東京の 2 ゾーンで GPU の容量不足が続き、実行環境の準備が完了する前に Lambda の有効化が失敗した。Small は Base との MAE 差が 0.65 人で、既存の CPU Lambda（3,008 MB・600 秒）で翌日分の非保存試験に成功した。GPU の確保に依存せず発行できるため、翌日・当日・午後版に Small を採用する。[翌日版](../forecast-daily.md#翌日版の基準モデル)は Chronos-3 Small を必須とし、保存済み Base への切替を廃止する。[GPU の定期実行](../forecast-flow.md)と同居の Strands Decider を停止し、行事補正には予定表と前年実績を使う。発行済みの記録は保持する。地図と精度表示には各日の前日発行版（Small または Mini）を使い、午後版は別に評価する。
- [#31](https://github.com/nuance-sudo/buri-hackathon/issues/31) の [イベント告知分類](../forecast-decider.md#日次運用の告知分類) は、GPU の確保を不要にし、従来の選択式の設問を使える OpenAI Decisions API に移す。外部送信は主催者の公開告知の抜粋と設問に限る。結果の利用は BuriKaigi の翌日追加版に限定し、失敗しても既存の予定と前年実績による予測を続ける。シークレットはスタック外に置き、CPU Lambda に必要な 1 件の読み取りだけを許可する。
- [#49](https://github.com/nuance-sudo/buri-hackathon/issues/49) で S3 Tables を `fact_pedestrian_hourly` と `gold_forecast` に限定して検証する。実測の MERGE と再処理、予測の不変性、監視・圧縮料金、権限、通常 Parquet への復帰を比較して表単位で決める。Iceberg のスナップショットが期限切れになっても予測の行は残す。
- [#12](https://github.com/nuance-sudo/buri-hackathon/issues/12) は読み取り専用ツールと固定応答から始め、Strands TypeScript と Bedrock を候補にする。[#50](https://github.com/nuance-sudo/buri-hackathon/issues/50) の AWS Context は、東京での提供とオントロジーの状態を再確認し、別リージョンで試す場合も合成データだけで用語定義の有無を比較する。実データは移さない。
- 常時稼働の推論エンドポイント、Aurora / DSQL、分散 Spark は今回の初期構成から外す。任意機能の障害時も PULSE・TRAM を利用できるようにする。

## コスト管理と受入

東京を第一候補とし、追加の AWS 利用料は月 1,000 円程度を目標とする。下表は配分案で、料金保証やリソース作成の承認を意味しない。既存の開発環境の料金は別に確認し、追加の計算資源は見積もりに含める。

| 項目 | 月の目安 | 確認と抑制策 |
| --- | ---: | --- |
| S3、Glue Catalog、Athena、S3 Tables 実験 | 250 円 | 過去版、リクエスト、小ファイル監視と圧縮を含める。必要な列・期間だけを読み、クエリ単位のスキャン制限と結果の保存期限を設定する。 |
| 収集、Scheduler、API、画面 | 150 円 | Amplify Basic のビルドを含む月間枠と API の別課金を確認。再試行、同時実行、PR 環境数を制限する。 |
| Bedrock、Context 実験 | 450 円 | モデル・呼び出し回数と Agent Units を計測。無料枠終了後も見積もり、超過見込みなら停止して固定例に切り替える。 |
| ログ、転送、予備 | 150 円 | 保持期間、税と為替、その他の配信費も確認する。 |

[#14](https://github.com/nuance-sudo/buri-hackathon/issues/14) で配備前に見積もり・予算通知・停止と撤収の手順を記録する。通知だけで請求は止まらない。新規有料リソースは事前承認後に作成する。[検証手順](../loop-harness.md) の Stage 1・2 と実 AWS の Stage 3、通信断を含む展示の Stage 4 を区別する。切替に失敗したら固定版のローカル展示に戻す。

## 判断に使う資料

- [Amplify の料金](https://aws.amazon.com/amplify/pricing/) · [PR プレビュー](https://docs.aws.amazon.com/amplify/latest/userguide/pr-previews.html) · [Web Functions の設定](https://docs.aws.amazon.com/lambda/latest/dg/web-functions-configuration.html)
- [Athena のスキャン制限](https://docs.aws.amazon.com/athena/latest/ug/workgroups-setting-control-limits-cloudwatch.html) · [S3 の料金](https://aws.amazon.com/s3/pricing/) · [S3 Tables の保守](https://docs.aws.amazon.com/AmazonS3/latest/userguide/s3-tables-maintenance.html)
- [Chronos-3 Small](https://huggingface.co/amazon/chronos-3-small) · [Chronos-3 Mini](https://huggingface.co/amazon/chronos-3-mini) · [AWS Context の提供範囲](https://aws.amazon.com/about-aws/whats-new/2026/12/aws-context-is-now-generally-available/) · [Context の料金](https://aws.amazon.com/data/context/pricing/)
