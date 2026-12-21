# DuckDB 版の地図 API をローカルで比較する

[#46 の合成 JSON 試験](web-functions.md)で扱わなかった Parquet 読み込みと、配信版の切替中に複数のリクエストが重なるケースを調べる。[テスト](../tests/duckdb-web.test.ts)はローカルの合成 fixture を使い、AWS への接続や認証情報を必要としない。

## 再現

Node.js 24 でリポジトリ直下の依存関係を用意して実行する。

```sh
npm test -- tests/duckdb-web.test.ts tests/web-function.test.ts
DUCKDB_WEB_TIMINGS=1 npm test -- tests/duckdb-web.test.ts --reporter=verbose --silent=false
```

1. 合成 fixture から Parquet とマニフェストを作り、予測・日別集計・路線を含む ZIP にまとめる。[配信用の読み込み処理](../src/api/toyama-archive.ts)でハッシュを検証して展開する。
2. 両経路で同じ `GET /map-bootstrap` をループバック HTTP で 3 件同時に送る。Event 側は関数ハンドラーを 3 つ用意し、各ハンドラーが独立した DuckDB を持つ。Web 側は HTTP サーバー 1 つで、同じ版の ZIP を開く Promise と DuckDB を共有する。
3. ステータス、配信版ヘッダー、レスポンス本文、ZIP を開いた回数を検査する。さらに Web 側で 1 件を処理途中で止め、新しい ZIP に切り替える。先に受け付けたリクエストは旧版の予測値 15、後のリクエストは新版の 30 を返すことを確認する。旧版は試験終了後に閉じる。

## ローカル計測例

Linux x64、Node.js 24.24.0、合成 ZIP 34,546 バイト。3 件の送信開始から全件の本文受信までを測る。最初の 1 組は ZIP の初回展開を含む。計測モードでは以降 20 組の中央値と 95 パーセンタイルを出す。通常のテストは 2 組で、時間を合否条件に含めない。

| 経路 | 初回 | 再利用時の中央値 | 再利用時の p95 | ZIP 展開回数 | 成功 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Event 相当、3 接続 | 129.2 ms | 41.2 ms | 70.3 ms | 3 | 63/63 |
| Web 相当、1 接続を共有 | 124.0 ms | 93.3 ms | 156.1 ms | 1 | 63/63 |

Web 側は ZIP の重複展開を減らせた。一方、[現行アダプター](../src/adapters/duckdb-local.ts)は接続ごとに SQL を順番に実行し、[DuckDB のスレッド数](../src/adapters/storage.ts)も 1 に設定している。同じ実行環境に複数の HTTP リクエストを入れても、同一接続上の SQL は直列になる。

実行環境の数は試験で固定した仮定で、両経路とも同一プロセスを使う。Lambda の起動、実際の同時実行数、S3、API Gateway、Cognito 認証、圧縮、ブラウザー描画、料金は測っていない。次に比較する場合は、同じ ZIP 上で接続数に上限を設けた方式と、1 接続を共有する方式の待ち時間・メモリを測る。実環境での検証には Arm64 用の依存関係、同時更新時の旧版の解放、認証と配信の検証が残る。
