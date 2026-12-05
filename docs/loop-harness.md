# Loop Engineering: 合成 fixture で検証

対象は [Issue #3](https://github.com/nuance-sudo/buri-hackathon/issues/3) の開発ループです。ここで使う画面と `/__loop/fixture` はハーネス専用です。本番 API の仕様、3D 地図、AWS Emulator・Fabric との接続は検証しません。Emulator が起動できない環境でもこのループを利用できます。 [Emulator スパイク](aws-emulator-spike.md) · [最小垂直スライス #9](https://github.com/nuance-sudo/buri-hackathon/issues/9)

## 手元で再現する

Python 3.12（venv と pip を含む）、Node.js 24、npm、GNU Make を使います。Linux または macOS の POSIX シェルを想定しています。初回の依存取得にはネットワークが必要ですが、テスト実行には AWS/Fabric の認証、外部のデータ・タイルは不要です。Linux で Chromium の OS 依存が不足する場合は、セットアップ後に `tools/loop/node_modules/.bin/playwright install-deps chromium` を実行します。

```sh
make setup
make seed
make up
# ブラウザーで http://127.0.0.1:4173 を開く
make verify
make logs
make down
```

- `make seed` は固定の合成 fixture を作業ツリー内の `.loop-state/` に上書きします。アプリ起動前・起動中どちらでも実行できます。未投入のまま起動すると画面に読み込み失敗を出します。
- `make down` はこの作業ツリーのサービスだけを停止します。`make reset` は停止して fixture を初期値に戻します。画面を再表示する場合は `make up` を実行します。成果物は削除しません。
- 4173 が使用中なら `LOOP_PORT=4174 make up` で変更できます。起動中にポートを切り替える場合は一度停止してください。
- `make verify` は一時ディレクトリと空きポートで別サービスを起動し、毎回 fixture を投入して検証後に終了します。`make up` や `make seed` を先に実行する必要はなく、手動起動の状態には触れません。
- 既存 Chromium を使用する必要がある環境では、実行可能ファイルの絶対パスを `PLAYWRIGHT_CHROMIUM_EXECUTABLE` に設定します。通常は `make setup` が Playwright 指定の Chromium を取得します。

## 何を検証するか

| 手段 | 検証 |
| --- | --- |
| pytest | 未投入時の HTTP 503、固定の JST 時刻と合成データの返却 |
| Vitest | 人流の正数、ゼロ、未計測がそれぞれ別の表示になる |
| Playwright | ローカル HTTP から受け取った合成値と時刻を固定画面サイズで表示。外部リクエストは阻止し、試みがあればテストを失敗させる |

実行ごとの成果物は `.artifacts/loop/` 配下に残ります。 `exit-codes.json` にハーネスと各テストの終了コード、各 `.log` に標準出力と標準エラー、正常時は `fixture.png`、ブラウザー起動後の失敗時にはスクリーンショットとトレースが残ります。依存未導入など、ブラウザーを起動できない失敗ではログと終了コードだけが残ります。`make logs` で直近の通常実行、故意に失敗させた実行、手動起動のログを表示できます。

`make verify-check-failure` は合成値 **42** に対して **999** を期待させ、ブラウザーテストが失敗したことと終了コード・ログ・画像・トレースを確認します。期待通りに検知できた場合だけこの自己検査は成功します。終了コードの伝播を直接見るには `LOOP_PROBE=1 make verify` を実行してください。このコマンド自体は非ゼロで終了し、fixture やコードは変更されません。

GitHub Actions では同じ Make コマンドを使用します。通常の PR と `main` への push が対象で、Draft PR のジョブはスキップします。失敗時も取得済みの成果物を 7 日間保存します。AWS/Fabric への接続・クラウド認証やシークレットは使用しません。
