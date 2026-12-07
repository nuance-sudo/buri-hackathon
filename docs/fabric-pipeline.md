# Fabric 収集・変換・集計パイプライン

Issue #8 の ETL は、取得した原本を OneLake に保存し、Silver で JST の 1 時間枠に正規化し、Gold でアプリ向けの集計を作ります。列順・型・NULL 可否・自然キー・区分は TypeScript 契約のエクスポートを使います。Stage 1 は同じ契約と合成原本を使って、標準 Python の独立実装と既存 TypeScript Adapter を照合します。 [Issue #8](https://github.com/nuance-sudo/buri-hackathon/issues/8) · [データ契約](data-contract.md) · [ADR 0003](adr/0003-data-contract-and-local-adapter.md)

| Notebook | 処理と出力 |
| --- | --- |
| [01 Bronze](../fabric/notebooks/01_bronze_ingest.ipynb) | 人流日次 CP932 CSV、日付別 GTFS v2 カタログと選定 ZIP、気象庁 CSV、イベント・地点・祝日マスタを保存。取得台帳のキーはソース・版・原本パス。 |
| [02 Silver](../fabric/notebooks/02_silver_transform.ipynb) | 8 テーブルを正規化。欠測と実測ゼロ、ダイヤ期間外と予定便ゼロ、気象品質と現象なしを区別。並べ替えた原本パスと SHA-256 の一覧を v1 の形式でハッシュ化。 |
| [03 Gold](../fabric/notebooks/03_gold_aggregate.ipynb) | [Spark SQL](../fabric/sql/) で人流と主気象、時間帯・曜日、人流地点と電停の直線距離、イベント比較の 4 マートを生成。 |
| [04 Export](../fabric/notebooks/04_export_snapshot.ipynb) | Silver・Gold の実行に対応する Delta 版を固定し、Parquet パート、マニフェスト、GeoJSON 3 層を出力。 |

取得は識別可能な User-Agent を付けて直列に行い、HTTP リクエストの間を既定で 2 秒空けます。原本と取得台帳がキャッシュ済みなら SHA-256 を検証して再利用します。404 はハッシュを `null` として記録し、HTML 応答や取得拒否時は停止します。原本修正や 404 の再取得には新しいデータ版を指定します。Silver・Gold は自然キーで Delta MERGE し、対象範囲から外れた行を除きます。同じソース版の値が衝突した場合は停止します。Bronze は版別の取得履歴を保持します。

実行結果は `_pipeline_run_result.json` と Delta の `pipeline_run_log` に保存します。GeoJSON には JST、EPSG:4326、データ区分、出典、注記を含めます。 `locations.geojson` はカメラ・電停・会場、`location_tram_access.geojson` はカメラから電停への直線、`pedestrian_summary.geojson` はカメラごとの有効・欠測・ゼロ件数、合計・平均、最新の有効観測日、座標精度を返します。座標順はすべて `[longitude, latitude]` です。

## Stage 1 の照合

リポジトリルートで Python 3.12 以上とビルド済みの TypeScript CLI を使います。比較の両側で同じ匿名合成原本を使い、合成の補助気象も v1 fixture の一部として保持します。

```sh
npm run build
npm run contract:export -- --output .artifacts/issue8-check/contracts
python -m fabric.toyama_pulse_fabric.pipeline \
  --source data/fixtures/synthetic/lakehouse \
  --contracts .artifacts/issue8-check/contracts --out .artifacts/issue8-check/python --repeat 2
npm run fabric:materialize -- \
  --input .artifacts/issue8-check/python/tables.json --output .artifacts/issue8-check/fabric
npm run fabric:materialize -- --validate-geojson .artifacts/issue8-check/python
npm run fixture:build -- --output .artifacts/issue8-check/local
npm run parity -- \
  --local .artifacts/issue8-check/local --fabric .artifacts/issue8-check/fabric \
  --report .artifacts/issue8-check/parity.json
```

`--repeat 2` は同じローカル状態ストアに 2 回 MERGE します。実行結果で各回の行数と重複件数を確認できます。TypeScript ブリッジは Python の 12 テーブルを契約型の Parquet に実体化します。pytest は取得・衝突・Notebook 定義を検証し、Vitest は既存 Adapter とのパリティ、GeoJSON、Spark SQL の投影と集計値を検証します。SQL 検証では一部の演算子とパラメーター記法を DuckDB に合わせます。 [pytest](../tools/loop/tests/test_fabric_pipeline.py) · [Vitest](../tests/fabric-pipeline.test.ts)

## 実入力の指定

`source` に合成入力ディレクトリ、または実入力の `acquisition.json` を指定します。実入力では相対パスを設定ファイルと同じディレクトリから解決します。次は 1 日分の指定例です。

```json
{
  "dataset_version": "toyama-2026-06-13-v1",
  "camera_ids": ["07"],
  "pedestrian_dates": ["2026-06-13"],
  "primary_weather_station_id": "47607",
  "locations": {
    "path": "toyama_ai_camera_locations.json",
    "source_name": "富山 AI カメラ参照座標",
    "source_url": "https://github.com/nuance-sudo/buri-hackathon/tree/main/data/reference",
    "license_note": "富山市・OpenStreetMap・国土地理院の帰属と利用条件は参照マスタの README を参照"
  },
  "events": {
    "path": "events_master.json",
    "source_name": "富山のイベント公表日程マスタ",
    "source_url": "https://github.com/nuance-sudo/buri-hackathon/tree/main/data/samples/toyama-events-weather",
    "license_note": "イベントごとの出典 URL と公表条件を参照"
  },
  "clock": {
    "path": "calendar.json",
    "source_name": "内閣府 国民の祝日",
    "source_url": "https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html",
    "license_note": "内閣府のウェブサイト利用条件を参照"
  },
  "weather": [
    {"id": "20260613", "format": "obsdl", "path": "jma_obsdl_20260613.csv", "station_name": "富山"}
  ]
}
```

- 地点マスタには既存の 27 カメラを使います。GTFS 電停は最新の採用フィードの座標、会場はイベントマスタの参照座標を使います。 `camera_ids` を省略すると全カメラを取得します。 [参照座標](../data/reference/README.md)
- 祝日マスタは `{"dates":["2026-06-13"],"national_holidays":[]}` の形式です。 `dates` は GTFS を照会する JST 日付で、`pedestrian_dates` と `auxiliary_dates` を省略した場合の取得日にもなります。イベント比較に使う開催日と基準日は取得範囲に含めます。マスタごとに `dataset_version` を指定できます。
- 主気象の実入力は `format: "obsdl"` を指定します。時別値の CP932 CSV を、**すべて数値**、**現象なし・品質情報・均質番号あり**で保存します。直接取得する場合は `path` を省略し、公式ダウンロード画面と同じ POST フィールド一式を `form` に渡します。気温・降水・日照・降雪・積雪の列を数値形式から読み込みます。風向を含む 3 行ヘッダーにも対応します。集計に使う同一観測所・時枠・指標に重複する気象ファイルは範囲を調整します。 [CSV 仕様](https://www.data.jma.go.jp/risk/obsdl/top/help3.html) · [取得オプションと移行手順](adr/0005-weather-obsdl-unification.md)
- AI カメラサイトの補助気象は既定で無効です。 `include_auxiliary=true` の場合は別ソースで `unverified`、`is_primary_source=false` として保存します。取得・加工・公開先の利用条件はソース単位で確認します。 [データ利用の方針](adr/0001-project-foundation.md#未確認事項)

## Fabric への配置と Data Factory

1. Fabric ワークスペースに Lakehouse を用意し、4 つの `.ipynb` をインポートして同じ Lakehouse を既定に接続します。Fabric Runtime 2.0 を想定しています。 `parameters` タグのセルがパラメーターセルとして認識されていることを確認します。 [Notebook のインポートとパラメーター](https://learn.microsoft.com/fabric/data-engineering/author-execute-notebook) · [Fabric Runtime](https://learn.microsoft.com/fabric/data-engineering/runtime)
2. Lakehouse の `Files/toyama-pulse/code/` に [Python パッケージ](../fabric/toyama_pulse_fabric/) と [SQL](../fabric/sql/) のディレクトリを配置します。 `contract:export` の全出力は `Files/toyama-pulse/contracts/` に、入力は `Files/toyama-pulse/input/` に置きます。
3. [Data Pipeline テンプレート](../fabric/pipelines/toyama_pulse_etl.json) の `workspaceId` と各 `notebookId` をインポート先の GUID に置き換え、Fabric DataPipeline の定義パート `pipeline-content.json` として適用します。画面で構成する場合も同じ順序で Notebook アクティビティをつなぎ、前段の成功を実行条件にします。 [DataPipeline 定義](https://learn.microsoft.com/rest/api/fabric/articles/item-management/definitions/datapipeline-definition)
4. Data Factory から実行し、`snapshots/<run_id>/` の成功ログとマニフェストを確認します。各テーブルは独立した Delta トランザクションなので、同じ Lakehouse に書き込む実行は直列にします。失敗した場合は原本キャッシュとログを調べてから再実行します。

| パラメーター | 既定値または動作 |
| --- | --- |
| `package_root`, `contracts_dir` | `/lakehouse/default/Files/toyama-pulse/` 配下の `code`、`contracts` |
| `source` | `input/acquisition.json`。合成照合ではアップロードした fixture ディレクトリを指定 |
| `bronze_root`, `output_root` | 同じルート配下の `bronze`、`snapshots` |
| `run_id` | Data Factory の実行 ID。Notebook を手動実行する場合は全段で同じ固有値を設定 |
| `include_auxiliary` | `false` |

01 のタイムアウトは 2 時間で、取得先の拒否時に再アクセスしないよう自動リトライは 0 回です。02〜04 のタイムアウトは各 1 時間、リトライは 60 秒後に 1 回です。

## Stage 3 と #14 の確認項目

1. まず合成 fixture を Fabric にアップロードし、同じ入力で Data Factory を 2 回実行します。成功ログ、Bronze の同一キー件数、Silver・Gold の行数、GeoJSON の SHA-256 を比較します。
2. 各実行から `_fabric_export_manifest.json`、`tables/`、`geojson/`、`_pipeline_run_result.json` を組でダウンロードします。上のローカル手順の `--fabric` にダウンロード先を指定して `npm run parity` を実行します。 `passed: true`、4 項目が `true`、`diffs: []` を確認し、出典と日時・NULL・配列の物理型を含む結果を保存します。GeoJSON は `npm run fabric:materialize -- --validate-geojson <download-dir>` で確認できます。
3. 実データは入力マスタ・取得日・利用条件が同じ出力同士で比較します。合成 fixture との値の比較には手順 1 の Fabric 実行を使います。実データと合成データは実行ログ・出典・区分で識別します。

#14 で Fabric 容量と認証、Notebook パラメーターの適用、Delta MERGE と出力の実行、パリティ、実ソースへの接続・取得量、実ファイルの配信範囲、AWS への版切替を確認します。 [実環境統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14)
