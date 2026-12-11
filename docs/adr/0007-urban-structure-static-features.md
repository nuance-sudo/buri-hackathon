# ADR 0007 都市構造の準静的特徴量

> 2026-12-11 [ADR 0008](0008-aws-hackathon.md) で更新。都市構造の契約を維持し、OneLake Shortcut の検証を見送りました。

2026-12-07 採用。店舗・道路・道路交通センサス・市営駐車場を、富山市 AI カメラの 27 地点を中心とする 250 m／500 m 円に集計する。予測発行時点で利用可能な版を選び、都市構造の追加による予測誤差の変化を同じ対象時刻と地点で比較できるようにする。 [Issue #33](https://github.com/nuance-sudo/buri-hackathon/issues/33) · [データ台帳と結合結果](../data-urban-structure.md)

## データの取得と利用

- Overture は STAC のリリース索引で候補ファイルを絞り、公開 S3 GeoParquet を DuckDB で bbox 抽出する。全世界ファイルを複製せず、Places と Transportation の抽出を別 Parquet に保存する。Places は CDLA-Permissive-2.0 に加え Apache-2.0 と CC0-1.0 の提供元があるため、抽出時に出典・ライセンスを保持する。Transportation は ODbL 1.0 として管理し、公開物には Overture と OpenStreetMap の出典を記載する。 [Overture の出典とライセンス](https://docs.overturemaps.org/attribution/) · [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)
- 道路交通センサスは 2021 年度秋季調査の交通量・道路構造を利用する。基本区間、交通量調査単位区間、観測が実施された基本区間を区別し、別区間の観測値の転用は区間内実測として数えない。CSV の接続路線や観測地名を地図で照合し、代表点を手動で記録する。照合外の区間は道路形状・代表点・交通量を補完せず、照合カバレッジを示す。 [国土交通省の調査結果・説明資料](https://www.mlit.go.jp/road/census/r3/) · [区間参照マスタ](../../data/reference/toyama_road_census_r3_central.json)
- 駐車場は令和 6 年度決算の市営 4 施設を採用し、住所・収容台数・利用台数などの事実を独自に転記する。圏内の合計にはバスの内数を含める。利用台数は 4 施設への入庫実績のため、民間駐車場や来街者全体には外挿しない。 [市営駐車場参照マスタ](../../data/reference/toyama_municipal_parking_r6.json)
- ETC2.0 は利用者判断で除外した。不動産情報ライブラリ API は認証と個別の利用条件が未確定のため保留とし、常時観測交通量 API #38 はアイデア保留を継続する。OneLake Shortcut の接続は当初 #14 の検証候補とした。 [採用方針の更新](https://github.com/nuance-sudo/buri-hackathon/issues/33#issuecomment-7470188957) · [#38](https://github.com/nuance-sudo/buri-hackathon/issues/38) · [#14](https://github.com/nuance-sudo/buri-hackathon/issues/14)

## 契約と集計

#32 の WGS84 接平面スケール、半径、v1.0.0 の版管理列と as-of 照合を再利用する。POI は全 bbox で ID と同名・同分類の近接重複を処理した後に円内を計数する。道路は線分と円の交差部分の長さを合計する。センサスと駐車場の最寄り距離は収録した参照点への直線距離とする。圏外にしか参照点がない場合も距離を保持する。 [#32 の設計](0006-static-mesh-population-features.md) · [集計実装](../../src/static-features/urban-structure/features.ts)

`gold_location_urban_structure` は `location_id, radius_m, stat_reference_date` を主キーとする拡張テーブル。TypeScript は JSON と DuckDB Parquet を実体化し、Fabric 用 Python は同じ正規化入力から独立に集計して TypeScript が出力した JSON Schema と Spark StructType で検証する。実データ成果物は `.artifacts/issue-33/` に保存する。Stage 1 は合成入力で契約と計算を検証する。 [型定義](../../src/contracts/static-features.ts) · [Fabric 用 ETL](../../fabric/toyama_pulse_fabric/urban_structure.py) · [検証ハーネス](../loop-harness.md)
