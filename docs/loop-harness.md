# Loop Engineering の検証フロー

| 段階 | 実行内容 | コマンド・条件 |
| --- | --- | --- |
| Stage 1 | 合成 fixture と検証画面の高速ループ。セットアップ後は外部通信・クラウド認証なしで実行できる | `make verify`、`make verify-check-failure`。CI でも実行する |
| Stage 2 | AWS Emulator 上で分析 API と S3・Glue・Athena の集計結果を検証する | Linux で Emulator 本体と `make setup-emulator` を準備し、`make verify-emulator` を実行する |
| Stage 3 | 実 AWS の限定環境で合成版の集計・切り戻しと固定プレビューの認証・配信を確認する | #14 で接続先と認証を明示的に切り替える |
| Stage 4 | 会場端末で PULSE・TRAM の 1 分デモを試す | #15 で画面と手順を記録する |

AWS 連携の変更は Stage 1、Stage 2 の順に確認し、実環境で確かめる項目は Stage 3 で扱います。 [ハーネス #3](https://github.com/nuance-sudo/buri-hackathon/issues/3) · [最小垂直スライス #9](https://github.com/nuance-sudo/buri-hackathon/issues/9) · [実環境の統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14)

## PR の検証範囲

個人開発での待ち時間を減らすため、[PR #172 の実行](https://github.com/nuance-sudo/buri-hackathon/actions/runs/51912486813) で約4分18秒かかった失敗検知の自己検査を、検証基盤の変更と手動実行に限定します。判定は [ci.py](../tools/loop/ci.py) で PR のマージ結果とベースを比較します。改名は削除と追加の両方を見ます。

| 変更内容 | 実行する検証 |
| --- | --- |
| README・AGENTS・HANDOFF、docs 内の対象文書・画像のみ | `git diff --check` |
| 単体テストや Stickler | 単体テスト・型検査・ビルドと必須 E2E（導入時30件） |
| 会話・予測・地図・路面電車・個別の E2E | 上記に関連するブラウザテストを追加。複数領域の変更は和集合 |
| 共通コード、未知のパス、main への push | `make verify` 全件 |
| ワークフロー・ハーネス・自己検査対象の変更、手動実行 | 全件と `make verify-check-failure` |

通常の PR で省いた回帰はマージ後の main で検出します。夜間の定期実行はありません。リリース前は Actions の Loop Engineering から手動実行できます。ローカルでは `LOOP_E2E_GREP=@smoke make verify` で必須分、`LOOP_E2E_GREP='@smoke|conversation' make verify` で会話関連を追加できます。指定を省くと全件です。自己検査はこの絞り込みを無視します。

## AWS 移行時に追加する検証

以下は [ADR 0008](adr/0008-aws-hackathon.md) の受入計画です。現在の Make ターゲットが自動で確認する範囲は上表の Stage 1・2 です。旧 Fabric 形式のテストはローカルの独立実装を照合します。

1. **Stage 1** では同じ合成入力を 2 回処理し、欠測、計測ゼロ、JST 日付境界、主キー重複、出典と版を照合します。予測は未来の情報を混ぜないこと、再実行で発行済みの行を変えないことを確認します。
2. **Stage 2** では Glue 外部表、Athena 集計、Web Functions のエンドポイントを操作ごとに検証します。[#48 の実測と代替試験](aws-emulator-spike.md#合成データによる追加検証) を参照してください。
3. **Stage 3** では承認範囲、予算、対象アカウントとリージョンを確認し、実 Athena と DuckDB の結果を照合します。PR 用の合成版と展示版の分離、認証・CORS、応答時間、メモリ、ログ、旧版への切戻しを確認し、一時環境を撤収します。
4. **Stage 4** では会場端末から展示用の地図を開き、[1 分の操作例](aws-rehearsal.md#1-分の操作例)に沿って人流と電車の予定本数を見比べます。予測の未着、AI や外部タイルのエラー時の表示を確認し、[展示 #15](https://github.com/nuance-sudo/buri-hackathon/issues/15) に証跡を残します。

## Stage 1 を手元で再現する

`make up` の画面と `/__loop/fixture` はハーネス専用です。`make verify` は分析 API と PULSEも起動します。 [分析 API の手動起動](api-contract.md#ローカルで実行)

Python 3.12（venv と pip を含む）、Node.js 22.12 以降または 24（Strands Harness は 22 以上が必要）、npm、GNU Make を使います。CI は Node.js 24 を使います。Linux または macOS の POSIX シェルを想定しています。初回の依存取得にはネットワークが必要ですが、テスト実行には AWS/Fabric の認証、外部のデータ・タイルは不要です。Linux で Chromium の OS 依存が不足する場合は、セットアップ後に `tools/loop/node_modules/.bin/playwright install-deps chromium` を実行します。

```sh
make setup
make seed
make up
# ブラウザーで http://127.0.0.1:4173 を開く
make verify
make logs
make down
```

- `make setup` はロック済みのルート、`tools/loop/`、`apps/web/` の npm 依存、ハーネスの Python 依存、Chromium を準備します。
- `make seed` は固定の合成 fixture を作業ツリー内の `.loop-state/` に上書きします。アプリ起動前・起動中どちらでも実行できます。未投入のまま起動すると画面に読み込み失敗を出します。
- `make down` はこの作業ツリーのサービスだけを停止します。`make reset` は停止して fixture を初期値に戻します。画面を再表示する場合は `make up` を実行します。成果物は削除しません。
- 4173 が使用中なら `LOOP_PORT=4174 make up` で変更できます。起動中にポートを切り替える場合は一度停止してください。
- `make verify` は一時ディレクトリと空きポートで検証サービスを起動します。合成 Parquet を毎回生成し、匿名の都市特徴量も同梱して分析 API と PULSEを別の空きポートから同一オリジンで配信します。検証後に両サービスを停止します。`make up` や `make seed` を先に実行する必要はなく、手動起動の状態には触れません。
- 既存 Chromium を使用する必要がある環境では、実行可能ファイルの絶対パスを `PLAYWRIGHT_CHROMIUM_EXECUTABLE` に設定します。通常は `make setup` が Playwright 指定の Chromium を取得します。

## 何を検証するか

| 手段 | 検証 |
| --- | --- |
| pytest | 未投入時の HTTP 503、固定の JST 時刻と合成データの返却 |
| `tsc --noEmit` と TypeScript ビルド | 実装とテストの型、Node.js 用 ESM CLI と PULSEのビルド |
| Vitest | ハーネスの人流表示、#7 の契約・Adapter・Fabric パリティ・参照座標、分析 API と S3 スナップショットの版切替・検証、TRAM ネットワーク契約・Haversine 直線距離と 80 m/分換算・ダイヤ密度表示 |
| Playwright | 固定カメラ・固定時刻・1280×720（TRAM は 1280×800）の MapLibre オフライン地図で WebGL 3 層パルス描画、時間帯スライダー（ラベル位置固定）、カレンダーの月移動による先読み・同月再利用・旧版応答の拒否と再取得、イベント開催地ピン、平日休日・表示モード・250m/500m 集計圏リング、都市特徴量、地点比較、TRAM レイヤー（ダイヤ密度グロー・主要電停ミニバー・電停ポップアップの地図枠内収まり）を確認。再生速度・時計・出典タブと 503、模擬 SageMaker プロキシ経由の配信も検証する。外部リクエストは阻止し、試みがあれば失敗させる |

実行ごとの成果物は `.artifacts/loop/` 配下に残ります。 `exit-codes.json` にハーネスと各テストの終了コード、各 `.log` に標準出力と標準エラー、正常時は `fixture.png`、`vertical-slice.png`、`pulse-map.png`、`month-cache.png`、`pulse-context.png`、`pulse-attributes.png`、`pulse-proxy.png`、`tram-density.png`、`tram-systems.png`、`tram-popup.png`、`tram-access.png`、ブラウザー起動後の失敗時にはスクリーンショットとトレースが残ります。依存未導入など、ブラウザーを起動できない失敗ではログと終了コードだけが残ります。`make logs` で直近の通常実行、故意に失敗させた実行、手動起動のログを表示できます。

`make verify-check-failure` は合成値 **42** に対して **999** を期待させ、Playwright だけが終了コード 1 になり、pytest・両方の Vitest・型検査・ビルド・分析 API の起動が終了コード 0 になることを照合します。PULSEの E2E も成功し、一覧の画像と、既存合成画面の失敗画像・トレースを確認します。期待通りに検知できた場合だけこの自己検査は成功します。終了コードの伝播を直接見るには `LOOP_PROBE=1 make verify` を実行してください。このコマンド自体は非ゼロで終了し、fixture やコードは変更されません。

GitHub Actions では同じ Make コマンドを使用します。通常の PR と `main` への push が対象で、Draft PR のジョブはスキップします。失敗時も取得済みの成果物を 7 日間保存します。AWS/Fabric への接続・クラウド認証やシークレットは使用しません。

PR の地図 E2E は合成地点の境界から初期カメラを決め、方位と傾きを 0、移動時間を 0 に固定します。外部タイルを使わず、初期画面サイズは PULSE が 1280×720、TRAM・予測が 1280×800、一覧が 960×540 です。通常の初期時刻は 2026-05-04 10 時 JST、予測は日付境界を含むシナリオ別の固定時刻です。CPU 描画で直列実行する Playwright 全体の制限は 540 秒、個別テストは 45 秒です。

### SageMaker とオフライン地図

Stage 1 は WebGL の SwiftShader を使い、`?basemap=offline-grid&date=2026-05-04&hour=10&motion=reduce` で描画を固定します。模擬プロキシは `/jupyterlab/default/proxy/4174/` の内側だけを Node サーバーに転送し、プレフィックス外で 404 を返します。PULSE の HTML、バンドル、API が同じプレフィックス配下に収まり、HTTP 400 以上・コンソールエラー・外部通信が 0 件であることを確認します。

### 富山 27 地点をローカルで確認する

依存セットアップ後、ルートから起動します。SageMaker Studio では認証済みのプロキシ URL（例 `/jupyterlab/default/proxy/4174/`）を末尾のスラッシュ付きで開きます。ループバックで直接開く場合は `http://127.0.0.1:4174/` です。

```sh
npm run preview:toyama
```

| 開く URL | 画面と用途 |
| --- | --- |
| [`/`](http://127.0.0.1:4174/) | [会話地図](#まちの動きの会話地図)。日付は画面上部で変更します。 |
| [`?date=2026-05-01&hour=8`](http://127.0.0.1:4174/?date=2026-05-01&hour=8) | 通常地図。カレンダーや「2 地点比較」を使います。 |
| [`?copilot=1`](http://127.0.0.1:4174/?copilot=1) | 以前の「地図に聞く」で定型質問を試すモックです。 |

ローカルの `.artifacts/real-2026-full/fabric-v2/` を優先します。この版の人流には 00〜23 時の枠があります。予測には [収集済みデータの対象期間・品質・照合手順](forecast-data.md) を確認してください。見つからない場合は地図プロトタイプの 27 地点・日別人流・気象・39 電停と GTFS 2 版から、内容ハッシュ別の `.artifacts/preview/` にプレビュー用 Parquet を生成します。この経路が収録している人流・気象・時別ダイヤは 05〜23 時です。 `-- --from-prototype` を指定すると、Fabric 出力があっても収録データを確認できます。

「通行者」タブの[催事の比較例](pulse-attributes.md)には属性列を持つ `.artifacts/real-2026-full/fabric-v2/` が必要です。地図プロトタイプでは総通過数を表示し、未収録の年代・性別は欠測とします。

人口・施設圏域は `.artifacts/issue-32/gold/`、都市構造は `.artifacts/issue-33/gold/` の生成済み JSON を参照し、富山市内電車の重複排除物理軌道 39 区間・6 系統は [toyama_tram_network.json](../data/reference/toyama_tram_network.json)、2026 年 19 件の公式イベントと開催地座標は地図プロトタイプから読み込みます。選択地点の 250m／500m 直線距離リングと右側ドロワーで居住人口の 5 年推移・Overture POI／歩行者系道路を比較でき、実データプレビューは[3D街並み](pulse-buildings.md)で開きます。地図左上から航空写真と3D街並みを選べます。 [地図プロトタイプ](map-prototype.html) · [MESH＋調査](data-mesh-plus.md) · [都市構造台帳](data-urban-structure.md) · [路線形状の出典](../data/reference/README.md#富山市内電車の路線形状)

### まちの動きの会話地図

[会話地図](http://127.0.0.1:4174/)は最新の実測日を開きます。通常のローカル起動では質問の判定に固定応答を使い、外部モデルを呼びません。[一般公開版](conversation.md#公開版の会話-api)ではログイン後に会話地図だけを使えます。

1. 上部で 2026-06-13 の「実測」を選び、地図右下の「まちの動き」で「富山駅と総曲輪を12〜14時台の合計で比較」と入力します。入力中は候補だけを表示し、送信か候補の選択で地図を更新します。
2. 「1時間だけ出店するならどこで何時？」で候補を絞り、「12時と13時を比較して」で各地点の差を確認します。表の時刻を選ぶと地図も切り替わります。
3. 上部の「都市プロファイル」（スマホは「詳細」）で「通行者」と「周辺環境」を確認します。詳細を閉じ、「まちの動き」を開くと会話を続けられます。
4. 同じ日の実測で「中央通りの13時を前週と比較」「何％増えた？」と続けると、前週（6 月 6 日）の 253 件から 298 件へ 17.8％ 増えたことを確認できます。「試食を通過数の5％分用意するなら？」では、入力した仮定で 15 個と試算します。来店や購入の予測はできません。
5. 「富山駅周辺の13時のランキング」「その中で一番少ないところは？」では、地図を動かさずに比較範囲を確認します。「上位5地点」か「駅周辺全体」と続けてください。

地図プロトタイプの収録版で年代を指定した場合は「全体で」と続けられます。属性別の集計には属性列を含む Fabric 出力が必要です。時間帯の合計・平均は終了時台を含み、欠測をゼロとして加算しません。

[出店候補を比べたときの画面](images/conversation-pop-up.png) · [質問の解釈と集計方法](conversation.md)

### 「地図に聞く」の操作モック

会話地図とは別の従来モックです。起動中のプレビューで[6月13日11時の簡易地図](http://127.0.0.1:4174/?copilot=1&date=2026-06-13&hour=11)を開きます。[#12](https://github.com/nuance-sudo/buri-hackathon/issues/12) の定型質問を試す画面です。外部モデルは呼びません。

1. 右下の「地図に聞く」を開くと再生が止まります。初期の比較対象は総曲輪フェリオ北西側と中央通り西口です。変更するには「2地点を比較」で主地点と比較地点を選び、詳細を閉じます。
2. 「全体のピークは？」を選ぶと、11〜15時台で2地点の延べ通過数の合計が最大になる14時台へ移動します。属性収録版の「30代のピークは？」では12時台に移動します。対象の5時間がそろわない場合は比較を保留します。
3. 「今の2地点を比較」と「最寄りの電停は？」は地図の時刻を使います。回答の「出典」で参照元を確認できます。パネルの「元に戻す」で、直前の質問の前に表示していた時間帯・年代・視点に戻れます。
4. 「表示設定」でカレンダーや詳細グラフを使えます。「地図に戻る」は選んだ日付の実測を表示します。

![2地点で推定30代の通過数が多い時刻を表示したモック](images/copilot-peak.png)

### 人流と路面電車の地図で予測を見る

[予測地図 #35](https://github.com/nuance-sudo/buri-hackathon/issues/35) のローカル版。上のプレビューを停止して、発行済みの台帳または単日フォルダを指定します。AWS への接続は行いません。

```sh
# 例として共通の walkthrough に保存した 12 月 14 日分を指定
main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
npm run preview:toyama -- --forecast-root "$main/walkthrough/forecast-aws-20261214"
```

[会話地図](http://127.0.0.1:4174/)は最新の実測日から始まります。上部で発行済みの予測がある日を選び、「予測」を確認します。Studio ではポート 4174 をプレビューします。

カレンダーでの照合やエリア別の比較には、通常地図を使います。

1. [日付を指定した通常地図](http://127.0.0.1:4174/?date=2026-12-14&hour=12)を開きます。「今日」で日本時間の当日に戻れます。外部タイルや動きを抑えて再現する例は `?date=2026-12-14&hour=12&basemap=offline-grid&motion=reduce` です。
2. カレンダーのミント色の破線は Chronos-3 Small または Mini の前日発行版がある日です。地図では予測・実測・予測と実測の差を選べます。発車予定が未収録の日は路面電車の本数を別の日から補いません。
3. 予測はその日の前日発行版のうち最新の一系列を表示します。雨・雪・行事の補正版がなければ初回版を使います。対象日に予測の発行がなければ実測と未発行の案内を表示します。「予測 − 実測」は正なら過大、負なら過小です。実測が先に届いた地点は評価台帳を待たずにグラフと地図に反映します。「実測との照合」は前日発行分の 05〜23 時台のうち台帳で実測と予測がそろった枠から MAE と WAPE を集計します。実測合計が 0 の場合、WAPE は未定義です。当日午後版・ローカル再計算・過去検証は集計から外します。

`--forecast-root` には `gold_forecast.json` のある単日フォルダ、または [日次台帳](forecast-daily.md) を展開したルートを指定できます。後者では `day-ahead/YYYY-MM-DD/`、同日の `evaluations/` の最新照合、`intraday/YYYY-MM-DD/` の午後版を読み込みます。データの更新後は画面を再読み込みします。合成データでの動作確認は `make verify` で行います。

予測のある日は地図上部で駅前エリアか総曲輪エリアを選びます。初期表示は駅前エリアの「エリア全体」です。隣のリストでエリア内の地点を選べます。地図上の地点を選ぶとエリアも切り替わります。地図の表示を切り替えても、[地図下のグラフ](images/forecast-areas.png)では同じ対象の予測（ミント色の破線）と実測（オレンジ色の実線）を比較できます。

エリア全体では各時刻に予測と実測がそろう地点の延べ通過人数を合計し、集計した地点数と全地点数を併記します。ゼロは含め、欠測は除きます。照合できない時刻には予測のみ、予測がない場合は実測のみを表示します。全地点の日別精度とモデル情報は地図上部の「精度・出典」から確認できます。

[合成データでの精度表示](images/forecast-cpu.png) では、各日の発行モデル（Small または Mini）、照合できた枠数、MAE と WAPE を確認できます。

#### 過去に発行した予測の扱い

12 月 14 日分のように後から比較用の Base が届いた日も、発行済みの Mini の値と発行時刻を使います。旧プレビューのフォルダに雨モデルがあっても、Base の再計算は行いません。

ローカルサーバーの `GET /forecast` は[表示用の型](../src/contracts/forecast.ts)で時刻別の人数、採用モデルと各版の発行時刻・版を返します。指定なしなら空の一覧です。ファイル名やパスはリクエストで指定できません。発行版のハッシュや対象日に不整合があるときは予測の表示を止めます。発行に使っていない比較用 GPU 結果だけが壊れている場合は、その比較を除外します。地図の地点は同じオリジンの `GET /locations` から取得します。元の台帳は公開ディレクトリに置かず、外部に配信しないでください。[東京の実測版](aws-preview.md)は認証後に固定 ZIP の表示用データを返し、初期表示は有効な実測のある最新日です。[予測の取得](api-contract.md#予測の取得)で過去検証の識別方法を確認できます。共通の版付き JSON 配信と AI 連携は引き続き検証します。

## Stage 2 を手元で再現する

公式 AWS Emulator を Linux に用意し、PATH に追加するか、`AWS_EMULATOR_BIN` に実行ファイルのパスを設定します。依存取得が済めば、検証時の接続先はループバックです。 [導入手順](aws-emulator-spike.md#バージョンと導入)

```sh
make setup-emulator
make verify-emulator
make logs-emulator
```

Emulator は認証を有効にして空きポートで起動し、テレメトリを無効にします。その回の CA で HTTPS のヘルスチェックを行い、各 AWS チェックの前に STS アカウントを確認します。終了時にプロセスと一時領域を片付けます。

結果は `.artifacts/emulator/<実行ID>/` の `exit-codes.json` と各 `.log` に残ります。`null` は未実行のステップです。失敗した場合は `make logs-emulator` で直近の実行を確認します。Stage 2 は `ToyamaPulseApiStack` の CDK synth、配備、未投入 503、v1 の正常・異常応答、v2 のデータ反映を検証します。続いて [都市データの集計と配信](aws-analytics.md) で収集用スタックの synth、Glue 外部表の登録、Athena での集計、合成 12 表の照合と S3 への公開を確認します。 [分析 API 契約](api-contract.md) · [ADR 0004](adr/0004-analytics-api-and-s3-snapshot.md) [Emulator の検証範囲](aws-emulator-spike.md#認証tls-と検証コマンド) · [最小垂直スライス #9](https://github.com/nuance-sudo/buri-hackathon/issues/9)
