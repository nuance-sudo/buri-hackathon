# ADR 0008 ぶり会議に向けた AWS 分析基盤と展示の範囲

2026-12-11 採用、2026-12-19 更新。東京での統合検証は [#14](https://github.com/nuance-sudo/buri-hackathon/issues/14) で完了した。展示端末での確認は [#15](https://github.com/nuance-sudo/buri-hackathon/issues/15) で扱う。[引き継ぎ](../../HANDOFF.md)

## 判断の背景

個人アカウントでの Microsoft Fabric 登録が難しく、容量・認証の準備に展示と予測の時間を割けない。2027-01-09 の [BuriKaigi 2027](https://toyama-eng.connpass.com/event/414926/) に集中し、Zenn Fabric コンテストへの応募、実 Fabric 連携、[OneLake 拡張 #37](https://github.com/nuance-sudo/buri-hackathon/issues/37) を見送る。来場者が富山駅と総曲輪の通行量と電車の予定本数を自分で見比べられることを展示の最低条件とする。

[ADR 0001](0001-project-foundation.md) の責務、[0003](0003-data-contract-and-local-adapter.md)・[0004](0004-analytics-api-and-s3-snapshot.md) の配信元、[0005](0005-weather-obsdl-unification.md)〜[0007](0007-urban-structure-static-features.md) の実 Fabric への引き渡しを更新する。ライセンス確認、obsdl、発行時点での版選択、地図の解釈、欠測とゼロの区別は維持する。旧 Notebook・SQL・Adapter は比較用に残す。既存の独立実装の照合は Stage 1 に残り、クラウドの Fabric アカウントは不要。

## 基本構成と移行順

| 境界 | 方針と検証 |
| --- | --- |
| 画面 | Amplify のチーム向け固定プレビューに React / Vite のビルドを手動配備する。マージ時の自動配備は行わない。Gen 3 Basic の適用は未確認。 |
| 認証と API | Cognito と API Gateway HTTP API の JWT 認証を全 13 経路で維持する。通常の Node.js 24 Lambda が TypeScript の共通ルーターで読み取りを処理する。 |
| 予測 | EventBridge Scheduler が予測用の CPU Lambda を 1 日 6 回起動し、実測・予測・照合結果を非公開 S3 の日次台帳に保存する。 |
| 配信 | 毎朝 08:40（日本時間）に別の Lambda が日次台帳と固定 ZIP を検証し、配信用 S3 の日次 ZIP を更新する。分析 API は固定版と日次版だけを読み、DuckDB で Parquet を検索する。 |
| 分析 | 過年度の時別表と出典表は通常の S3 に保管する。[#45](https://github.com/nuance-sudo/buri-hackathon/issues/45) の [Glue・Athena 集計](../aws-analytics.md)と `snapshots/current.json` による版切替を、[12 月の実データ](../aws-analytics-real-data.md#東京での実行記録)でも確認した。実測地図のリクエストは Athena を呼ばない。 |

### 2026-12-15 の判断

[#46](https://github.com/nuance-sudo/buri-hackathon/issues/46) では[東京で Web Functions を比較](../web-functions.md#東京での比較結果)した。合成版の共通 12 経路は一致し、5 月分の初回応答も短かった。一方、IAM 認証のエンドポイントに直接送った許可 Origin の事前確認が 403 となり、年内分の追加試験では再訪 5 件中 4 件が 503 になった。過年度を含む JSON の一括展開は両方式で失敗した。試験環境は撤収済み。

現行の認証経路と実測版の月別取得を東京で確認できたため、展示にはこの構成を使う。API Gateway の背後で Web Functions を使う案や Hono を加える案は比較していない。今回はルーターの置き換えや再試験を行わない。

[#47](https://github.com/nuance-sudo/buri-hackathon/issues/47) の PR ごとのプレビューは今回の配備範囲から外す。チームの実測版を共有したまま URL だけを分けても、API とデータの分離にはならない。CI では合成データを使い、認証情報や実測データを渡さない。

### 固定プレビューと日次更新

2026-12-14 に [チーム限定のプレビュー](../aws-preview.md) を Cognito Lite の個人別ログインに変更した。共有コードでは利用者単位で停止できず、画面と API に二度入力が必要だった。管理者だけがユーザーを作成し、Cognito の認可コードフローと PKCE、API Gateway の JWT オーソライザー、専用の読み取りスコープを使う。静的ファイルは公開し、分析データの読み取りを認証で制限する。展示本番の公開範囲は #15 で確認する。

同日、チームの固定プレビューに限り、ローカルの 27 地点の実測と 39 電停の予定を配信する。通年の全表を JSON として毎回展開すると Lambda のメモリを圧迫する。そこで画面の参照表を Parquet のまま専用 S3 に置き、Linux x64 の DuckDB とローカル共通の問い合わせを使う。カレンダー用の日別集計と検証済みの予測表示データだけは事前に作る。CDK で ZIP の SHA-256 と読み取り先を固定し、旧版への切り戻しを可能にする。API から日次予測の台帳には接続しない。PR ごとの環境や CI に実測を持ち込まない。

2026-12-15 追記。#14 の固定 ZIP では日次照合後も 12 月 14 日が未着のままだった。チーム限定プレビューに[毎朝の更新](../aws-preview.md#毎朝の人流更新)を加えた。予測ジョブに配信権限を持たせず、専用 Lambda で台帳を読み取り、検証後に版管理された単一 ZIP を条件付きで置換する。API は固定 ZIP と日次 ZIP だけを読み、旧版に戻せる。予測と実測を同じ応答版に保ち、更新の失敗を予測の発行から切り離す。

12 月 6〜13 日は前日発行版がないため、プレビューを作る際に限り過去検証を追加する。対象日の 2 日前までの 28 日間を使い、推論後に当日の実測を照合する。後日訂正された入力が含まれ得るため、再計算時刻を記録し、カレンダー、地図、精度表で事前発行と区別する。発行済みの日付と重なる指定は拒否する。

[月別の人流取得](../api-contract.md#地図の人流を月単位で読む) では既存の API Gateway と Cognito を維持する。日付選択のたびに 27 地点の全項目を送ると、同じ月を見比べる際の通信が増える。そこで DuckDB で指定した月の地図用の列を抽出し、画面で最大 3 か月分を再利用する。最初の 1 日だけなら圧縮後の送信量が増えるため、カレンダーに表示した月と実際に必要な月だけを読む。毎朝の台帳更新では過去の値も訂正され得る。月別の版がないため、配信版が変わったら全キャッシュを無効化し、表示する月から読み直す。

## 実データ集計の接続（#96）

既存の日次取得が保存する人流 Bronze 台帳と、版を固定した気象・GTFS・イベント原本を [TypeScript の入力処理](../../src/analytics/real-input.ts)で受け取る。分析用の独立した人流収集は起動しない。取得締切と原本ハッシュを照合し、未提供・有効版なし・計測されたゼロを区別する。合成 fixture の既存経路はテスト用に維持する。

各版の Silver 8 表と DuckDB 参照 Gold 4 表を生成し、東京の版別 Glue DB / Athena CTAS の結果を全ページ照合してから分析用ポインターを切り替える。原本・入力範囲・再現用 SQL・実行記録を版とともに保存する。失敗した候補は現行にしない。既存の予測台帳・地図プレビューの配備経路は別のままとする。[運用手順](../aws-analytics-real-data.md)

2026-12-16 に東京で初回と後続の集計を実行した。[Athena engine 3](https://docs.aws.amazon.com/athena/latest/ug/engine-versions-reference-0003.html) の時刻精度に合わせて、分析用 Parquet ではミリ秒未満を切り捨てる。取得締切付近の版選択が変わらないよう、原本と入力台帳には元の精度を残す。[Glue の無分割表](https://docs.aws.amazon.com/glue/latest/webapi/API_TableInput.html)には空の分割キーを指定する。

2026-12-16 に手動検証から[日次分析](../aws-analytics-real-data.md#日次分析の運用)へ移行した。既存の 08:10 取得と 08:40 地図更新の後、09:10 JST に専用の Lambda を起動する。取得側を変更せず、分析が失敗しても予測・地図を継続できるようにする。直近 11 日間を保存済みの台帳から再集計し、遅着や訂正を反映し、取得エラーや採用済み実測の消失があれば更新を保留する。対象期間と採用入力が同じなら Athena を再実行しない。取得の観測日上限が 1/9 のため、1/11・12 も 1/9 を終端とする。

検証後も Glue の登録や集計ファイルが失われる可能性がある。そこで実 AWS での切り戻しは、対象版の全 12 表を再照合してから実施する。切替ごとにポインターに固有の ID を付け、同じ版への復元で以前の ETag が再び有効になるのを防ぐ。[#96](https://github.com/nuance-sudo/buri-hackathon/issues/96) をその実行記録の確認先とする。

## PULSE の属性比較

2026-12-16、[#76](https://github.com/nuance-sudo/buri-hackathon/issues/76) では地点詳細に[通行者の比較](../pulse-attributes.md)を追加する。既存の時別明細で1地点の当日と過去4週を取得できるため、地図用の月別配信量を増やさずに集計できる。年代と性別の組み合わせは原本から分からない。3Dでは選択した軸の割合を服の色で近似し、表で件数と分類率を確認できるようにする。案内係の配置を考えるための数値はモデルの応答に依存させない。詳しい分析に使う条件と出典をメモにまとめ、対話機能は #12 で扱う。

[#75 の利用場面](../personas-and-use-cases.md)では、案内場所と配置時間の両方を決めたい。1地点ずつ読み取ると、時間帯によって通過数の順位が変わることを見落としやすい。地図の年代と比較表の年代を共有し、2地点の時間別件数を同じ縮尺で並べる。年代を選んだときだけ全地点の当日明細を一括で取得する。地図は開始時の1時間を表示し、時間帯の合計と普段比は比較表で示す。属性のない予測・平日平均・土日祝平均には年代別の値を表示しない。

## 予測と任意機能

2026-12-11 に [既存の人流原本と取得記録](../forecast-data.md) を照合した。27 地点の履歴があるため、過年度の追加と並行して過去検証を始める。一括取得では各日の予測時点に公開済みだった値を確定できない。事前予測には取得時刻で選べる入力版が必要なため、日次更新と予報の保存も同時に進める。

- [#26](https://github.com/nuance-sudo/buri-hackathon/issues/26) で発行時点までに取得したデータだけを結合する。対象時刻の実測天候を予報の代用にしない。27 地点×翌日 24 時間を目標とし、観測可能時間と有効件数を併記する。
- [#27](https://github.com/nuance-sudo/buri-hackathon/issues/27) は前週値と直近 4 週の同曜日・同時刻平均を基準とし、過去人流ラグ、Chronos-3 Mini のローカル CPU 推論を比較する。時系列分割・同一発行条件と評価集合で MAE、WAPE（実測合計ゼロは未定義）、カバレッジ、時間、メモリを記録する。基準モデルとの[初回比較](../forecast-backtest.md)は完了した。Small のアンサンブルと各補正の効果は [#69](https://github.com/nuance-sudo/buri-hackathon/issues/69) の過去検証で比較した。
- [#28](https://github.com/nuance-sudo/buri-hackathon/issues/28) は東京で短期運用を開始した。前日中に発行し、地点・対象時刻・発行時刻・モデル版・入力版を保存する。発行済み予測は上書きせず、照合結果と集計を別に保つ。実績日数のみを報告し、過去検証は別に示す。
- 2026-12-13 に検討した GPU での Base 優先運用を、12 月 14 日に取りやめた。11 月 1 日〜12 月 5 日の過去検証で、05〜23 時台の有効な 33 日 × 26 地点、16,302 枠を比較した。MAE / WAPE は Mini 64.04 人 / 26.85%、Small 62.68 人 / 26.28%、Base 62.03 人 / 26.01%。Small は Mini より MAE が 2.13% 低く、26 地点中 20 地点、33 日中 22 日で改善した。同じ 28 日分を入力した CPU・float32 の未補正比較であり、補正後の運用成績とは分けて扱う。
- 12 月 14 日の定刻実行では東京の 2 ゾーンで GPU の容量不足が続き、実行環境の準備が完了する前に Lambda の有効化が失敗した。Small は Base との MAE 差が 0.65 人で、既存の CPU Lambda（3,008 MB・600 秒）で翌日分の非保存試験に成功した。GPU の確保に依存せず発行できるため、翌日・当日・午後版に Small を採用する。[翌日版](../forecast-daily.md#翌日版の基準モデル)は Chronos-3 Small を必須とし、保存済み Base への切替を廃止する。[GPU の定期実行](../forecast-flow.md)と同居の Strands Decider を停止し、行事補正には予定表と前年実績を使う。発行済みの記録は保持する。地図と精度表示には各日の前日発行版（Small または Mini）を使い、午後版は別に評価する。
- [#31](https://github.com/nuance-sudo/buri-hackathon/issues/31) の [イベント告知分類](../forecast-decider.md#日次運用の告知分類) は、GPU の確保を不要にし、従来の選択式の設問を使える OpenAI Decisions API に移す。外部送信は主催者の公開告知の抜粋と設問に限る。結果の利用は BuriKaigi の翌日追加版に限定し、失敗しても既存の予定と前年実績による予測を続ける。シークレットはスタック外に置き、CPU Lambda に必要な 1 件の読み取りだけを許可する。
- [#49](https://github.com/nuance-sudo/buri-hackathon/issues/49) の S3 Tables 比較は見送った。分析用 Parquet と配信用 ZIP は通常の S3 を継続する。
- [#12](https://github.com/nuance-sudo/buri-hackathon/issues/12) の[会話地図](#会話地図の判定と分析)は条件の読み取りと計算を分ける。[#50](https://github.com/nuance-sudo/buri-hackathon/issues/50) の AWS Context は、東京での提供とオントロジーの状態を再確認し、別リージョンで試す場合も合成データだけで用語定義の有無を比較する。実データは移さない。
- 常時稼働の推論エンドポイント、Aurora / DSQL、分散 Spark は今回の初期構成から外す。任意機能の障害時も PULSE・TRAM を利用できるようにする。

## 日次予測モデルの統一

2026 年 12 月 17 日。[#26](https://github.com/nuance-sudo/buri-hackathon/issues/26) の翌日予測で、推論と運用から LightGBM を外す。初回版と当日版は地点ごとの Chronos-3 Small を維持する。降水版では同じモデルに複数地点の人流と外部変数を入力し、従来の地点別降水補正を残す。[入力の時刻と旧ファイルの扱い](../forecast-daily.md#降水予報付きの更新版)を定めた。発行済み予測は置換しない。

[過去検証 #69](../forecast-rain.md#small) と同じ実測・前週値・予測がそろう 05〜23 時台で、10 月 1〜30 日の 14,649 枠から木モデルを使わない 8 候補の MAE 最小を選んだ。この期間の WAPE は従来併用版の 17.59% に対して採用候補は 18.02%。以降は候補を固定した。

| 方式 | 11/1〜12/5 の WAPE（14,820 枠） | 12/6〜12 の WAPE（3,458 枠） |
| --- | ---: | ---: |
| 従来の Small ＋ LightGBM ＋ 地点別補正 | 22.46% | 23.69% |
| Small 多地点・曜日・土日祝・降水予報 | 22.79% | 21.71% |
| 同上 ＋ 地点別補正 | 22.43% | 21.99% |

主期間はほぼ同等で、追加週は改善した。主期間で 0.5 mm 以上の予報の枠は 30.89% から 24.36% に改善、未満の枠は 21.32% から 22.02% に悪化した。運用と同じく降水予報の欠測時に両方式とも地点別の Small に戻すと、主期間は 22.48% → 22.43%、追加週は 23.91% → 22.19% だった。過去に分析した期間の再利用で、予報は後日取得、過去検証では地点倍率を日ごとに再計算した。運用で係数を固定した場合の効果は実測と照合して確認する。

[午後版](../forecast-flow.md#当日午後版)も同じ予測モデルに統一し、地点・気象・屋根の補正を続ける。2 地点間の再配分は廃止する。履歴の再現と既存の研究に限り LightGBM を残す。

[旧方式の研究](../route-share.md) の 8 月 1 日〜12 月 12 日の過去予測に、運用中の屋根等のグループ係数を適用した。2 地点の予測合計をそろえ、旧方式の割合で再配分した場合と各地点の補正値をそのまま使った場合を比較した。地下道側の割合の MAE は全 1,408 時台で 5.19 → 5.81 ポイント、降水予報 0.5 mm 以上の 236 時台で 11.23 → 12.66 ポイントに悪化した。全体の人数の MAE も地下道南口で 36.00 → 36.30 人、マリエ富山西側で 135.46 → 142.82 人となった。これは過去の入力による再配分の影響の試算であり、Small の発行後の成績は別に追跡する。

## 会話地図の判定と分析

2026-12-19、[#12](https://github.com/nuance-sudo/buri-hackathon/issues/12) の候補選択は [OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions) に一本化し、Jev を今回の対象から外した。既存の告知分類でも選択肢の検証を実施しており、表示の種類、時刻の関係、集計の3問を1回で判定できる。地点 ID と時刻は入力と収録範囲に照らし、開始・終了、2時刻の差、1時間だけの出店を区別する。地図は検査済みの操作だけを受け取る。[会話例と条件の優先順位](../conversation.md)

分析では1つの読み取り操作を Amazon Bedrock Converse で選ぶ。ブラウザで #9 と同じ版の明細を計算し、説明文と表に差し込む。数値の再生成や追加のモデル往復は不要で、予算と応答の検証が単純になる。この範囲では Strands の反復処理や AgentCore の常駐環境を追加しない。複数ツールの連鎖や会話の永続化が必要になれば再検討する。AWS Context の比較は #50 に分ける。

通常のローカル起動と CI は固定応答を使う。チーム限定プレビューでは、実際の入力から表示を選べるかを試す。入力中と送信時の質問、直近2問、地図の条件を対象にし、回答文と観測値は送らない。分析は [Nova 2 Lite の国内推論](https://docs.aws.amazon.com/jp_ja/bedrock/latest/userguide/model-card-amazon-nova-2-lite.html)を使い、東京・大阪に処理を限定する。既存の分析 API と日次処理から推論権限を分離し、Cognito 認証付きの会話 API で[期限とチーム全体の回数](../conversation.md#チーム限定プレビュー)を管理する。

2026-12-20、会話地図をチーム版の初期画面とした。日次更新後の通常地図と同じ日付・数値で話せるよう、固定の2日間を外し、有効な実測日と発行済み予測を既存 API から取得する。全期間の明細を起動時に読むと表示が遅れるため、選択日と7日前の分だけを同じ版から読む。日付とデータ種別はアプリで照合し、前週比較の基準には実測だけを使う。試験の回数は使用済み分と期限を引き継いで10倍に広げ、短時間の集中を警告ログで確認できるようにした。

次の検証では、Decisions で作った操作候補を原文と照合し、条件の食い違いが残る場合だけクラウド上のモデルで再解釈する。端末にモデルを用意せず、会場でも同じ条件で速度と費用を比較できる。短い条件抽出に向く Claude Haiku 5.5 を第一候補とし、Amazon Ergo 1.0 を比較対象にする。採用は[日本語の合成質問を使った評価](../conversation.md#再解釈の比較案)で判断する。いずれも現行の分析ツール選択とは別の検討で、実装や配信設定は変更していない。

## コスト管理と受入

東京で運用し、追加の AWS 利用料は月 1,000 円程度を目標とする。[現在の試算](../aws-preview.md#費用と運用判断)を参照する。下表は当初の配分案で、料金保証やリソース作成の承認を意味しない。既存の開発環境の料金は別に確認し、追加の計算資源は見積もりに含める。

| 項目 | 月の目安 | 確認と抑制策 |
| --- | ---: | --- |
| S3、Glue Catalog、Athena、S3 Tables 実験 | 250 円 | 過去版、リクエスト、小ファイル監視と圧縮を含める。必要な列・期間だけを読み、クエリ単位のスキャン制限と結果の保存期限を設定する。 |
| 収集、Scheduler、API、画面 | 150 円 | Amplify の配信量と API の別課金を確認し、再試行と同時実行を制限する。 |
| Bedrock、Context 実験 | 450 円 | モデル・呼び出し回数と Agent Units を計測。無料枠終了後も見積もり、超過見込みなら停止して固定例に切り替える。 |
| ログ、転送、予備 | 150 円 | 保持期間、税と為替、その他の配信費も確認する。 |

新規有料リソースは事前承認後に作成する。予算通知だけで請求は止まらない。[検証手順](../loop-harness.md) の Stage 1・2 と実 AWS の Stage 3、会場端末での展示の Stage 4 を区別する。展示にはチーム限定プレビューを使い、[1 分の操作例](../aws-rehearsal.md#1-分の操作例)に沿って来場者が地点と時間を変えて比較できることを確認する。

## 判断に使う資料

- [Amplify の料金](https://aws.amazon.com/amplify/pricing/) · [PR プレビュー](https://docs.aws.amazon.com/amplify/latest/userguide/pr-previews.html) · [Web Functions の設定](https://docs.aws.amazon.com/lambda/latest/dg/web-functions-configuration.html)
- [Athena のスキャン制限](https://docs.aws.amazon.com/athena/latest/ug/workgroups-setting-control-limits-cloudwatch.html) · [S3 の料金](https://aws.amazon.com/s3/pricing/) · [S3 Tables の保守](https://docs.aws.amazon.com/AmazonS3/latest/userguide/s3-tables-maintenance.html)
- [Chronos-3 Small](https://huggingface.co/amazon/chronos-3-small) · [Chronos-3 Mini](https://huggingface.co/amazon/chronos-3-mini) · [AWS Context の提供範囲](https://aws.amazon.com/about-aws/whats-new/2026/12/aws-context-is-now-generally-available/) · [Context の料金](https://aws.amazon.com/data/context/pricing/)
