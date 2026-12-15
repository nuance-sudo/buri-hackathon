# TOYAMA 3D Lab — Codex Cloud の準備と再開

[Issue #81](https://github.com/nuance-sudo/buri-hackathon/issues/81) の建物高さ整備を、本体と並行して進める制作環境。2026-12-15 に準備。

## このブランチの範囲

`feat/toyama-3d-lab` は `46d0ab3d529430bef447bfc22d4e5dd3640d6730` から作成した。独立した [制作ビューア](../apps/map-lab/) とセットアップ入口を用意する。初期表示は[PULSE 27地点](pulse-buildings.md)。[総曲輪一〜四丁目352件](sogawa-town.md)と周辺64件も選択可能（[拡張範囲と検証](sogawa-district.md)）。選択できる詳細版は [総曲輪の実建物10棟パイロット](sogawa-building-pilot.md)。公表高さ5棟・高さ未確認5棟を収録し、従来の合成3棟も環境確認用として切り替えられる。本体への統合は次段階。

本体の予測処理、AWS、Emulator、人流APIを起動する必要はない。必要な依存はLabのlockfileから導入する。ルートの `make setup` は全体開発用であり、この環境の初期設定には使わない。

## 環境に設定する内容

| 項目 | 設定 |
| --- | --- |
| 環境名 | TOYAMA 3D Lab |
| リポジトリ | nuance-sudo/buri-hackathon |
| 作業ブランチ | feat/toyama-3d-lab |
| ランタイム | Node.js 24、npm |
| 利用者 | Only me |
| Install script | リポジトリルートで `bash tools/map-lab/setup.sh` |
| 起動 | リポジトリルートで `bash tools/map-lab/start.sh` |
| 検証 | リポジトリルートで `bash tools/map-lab/verify.sh` |
| HTTP Preview | 4175 / HTTP。利用できる場合に専用ポートを登録 |
| シークレット | 初期構成では不要 |
| 初期ネットワーク | リポジトリ取得とnpmのパッケージ取得。総曲輪の既定背景は地理院淡色地図。`?dataset=sogawa&basemap=offline` または合成データは外部タイル非依存 |

Cloud環境のセットアップがmainをチェックアウトして始まった場合は、先に `feat/toyama-3d-lab` を取得・チェックアウトしてからInstall scriptを実行する。このファイルと `apps/map-lab/package-lock.json` が存在することを確認する。

セットアップ前にブランチを指定できないUIでは、Install scriptに次の初回準備を含める。変更のある作業ツリーは切り替えずに停止する。

```sh
set -euo pipefail
if [ ! -f tools/map-lab/setup.sh ]; then
  if [ -n "$(git status --porcelain)" ]; then
    printf '%s\n' 'Uncommitted changes found. Select feat/toyama-3d-lab without overwriting them.' >&2
    exit 1
  fi
  git fetch origin feat/toyama-3d-lab
  git switch feat/toyama-3d-lab
fi
bash tools/map-lab/setup.sh
```

すでにローカルに同名ブランチがありセットアップファイルが見つからない場合は、自動でリセットせず、リモートとの差分を確認してから続ける。

プレビューはViteのホスト検証を有効のまま使用する。プレビューのホスト名が拒否された場合は、画面で確認した正確なホスト名を `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS` に設定して再起動する。ワイルドカードの全許可や `allowedHosts: true` は使わない。URLのパスやトークンは環境変数に入れない。

## 手元での起動

リポジトリルートから実行する。

```sh
bash tools/map-lab/setup.sh
bash tools/map-lab/start.sh
```

`http://127.0.0.1:4175/` を開く。4175が使用中の場合は起動を中止するため、既存の本体プレビューとポートを取り違えない。

ネットワークインターフェースの列挙が制限される実行環境では、Viteが `uv_interface_addresses` エラーになる場合がある。その場合の同一ホスト内の確認には `bash tools/map-lab/start.sh --host 127.0.0.1` を使う。CloudのHTTP Previewには既定の `0.0.0.0` で起動する。

別のターミナルから、次のコマンドで実データの再生成一致、合成・実データ、型・ビルドを検証する。

```sh
bash tools/map-lab/verify.sh
```

## 既存のCloud環境に更新を取り込む

2026-12-15に作成した環境は `7cf0335c1534565825f0493c492b0219b9c6586d` を初期スナップショットとして公開済み。GitHubの同名ブランチが進んでも、保存済み環境や起動済みタスクは自動ではそのコミットへ更新されない。

新しいタスクで次の指示を渡す。既存の作業変更・別ブランチがある場合は、状況を確認し、上書きするリセットは行わない。

```text
TOYAMA 3D Lab環境で、総曲輪パイロットを更新・表示してください。
/workspace/buri-hackathon の作業ツリーがcleanであること、
ブランチが feat/toyama-3d-lab であることを確認してください。
git fetch origin feat/toyama-3d-lab を実行し、
git merge --ff-only origin/feat/toyama-3d-lab で取り込んでください。
分岐・未コミット変更があれば上書きせずに報告してください。

AGENTS.md と docs/sogawa-building-pilot.md を読み、
npm_config_cache=/tmp/toyama-3d-lab-npm を使って
bash tools/map-lab/verify.sh を実行してください。
bash tools/map-lab/start.sh をポート4175で起動し、
総曲輪10棟（公表高さ5、未確認5）の表示と、
?dataset=synthetic&basemap=offline の合成3棟への切替を確認してください。
型・ビルド、HTTP応答、ブラウザ表示の結果を分けて報告してください。
mainへのマージ、公開範囲の変更、有料リソース作成は含みません。
```

## Cloud環境の作成時に渡す指示

```text
TOYAMA 3D Labという非公開のCodex Cloud環境を準備してください。
リポジトリは nuance-sudo/buri-hackathon、ブランチは feat/toyama-3d-lab です。

最初に作業ブランチを確認し、AGENTS.md、README.md、docs/adr/0008-aws-hackathon.md、
docs/map-lab-cloud.mdを読んでください。mainから始まった場合は、専用ブランチを
取得・チェックアウトし、既存の作業変更がある場合は上書きせずに報告してください。

Node.js 24を使用し、リポジトリルートで bash tools/map-lab/setup.sh を実行してください。
Install scriptに同じコマンドを設定してください。
セットアップ前にブランチを選べない場合は、この文書の初回準備付きInstall scriptを使ってください。
起動コマンドは bash tools/map-lab/start.sh、HTTP Previewは4175です。
利用者はOnly meとし、AWS認証情報や外部AIのAPIキーは追加しないでください。
総曲輪の実データと合成データの画面、bash tools/map-lab/verify.sh の結果を確認してください。
環境の保存・利用可能化の状態を報告し、未完了の手順があれば明記してください。
```

環境作成と公開（利用可能化）、HTTP Previewの操作は、利用中のアプリ・アカウントに表示されるUIで確認する。リポジトリに設定ファイルを置いたことだけではCloud環境の登録完了を意味しない。

## タスク開始時に渡す指示

```text
Issue #81の3D建物データ整備を、feat/toyama-3d-labで進めてください。
最初にAGENTS.md、docs/map-lab-cloud.md、Issue #81の本文・コメントを読み、
専用ブランチと既存の変更を確認してください。

まずブランチの更新を取り込み、docs/sogawa-building-pilot.md を読んでください。
制作ビューアの初期画面はPULSE 27地点で、総曲輪352件と周辺64件と資料照合10棟と合成3棟へ切り替えられます。
総曲輪の未確認5棟・保留棟と富山駅前側を対象に、公開資料とOSM/Overture等を調査し、
建物輪郭・高さ・出典・ライセンス・取得日・確認状態を対応付けてください。
合成fixtureは合成として維持し、実データは別のファイルにしてください。
高さ不明はnullで保持し、表示用高さとは分けてください。
公式値・モデル推定・階数換算・現地計測を区別してください。
利用条件未確認の画像・データを公開用データへ混ぜないでください。

20棟について取得できた情報と欠損を報告し、ユーザーが現地で確認すべき建物を
位置・地図リンク・撮影方向・確認項目付きのリストにしてください。
作成したデータをビューアで表示し、必要な検証と作業履歴を残してください。
本体へのマージ、新規有料リソース、一般公開はこのタスクに含めません。
```

## データの受け渡し

- 建物はWGS84のGeoJSONで、座標は経度・緯度の順。
- 建物IDで形状・高さ・出典・調査結果を結ぶ。別ソースの輪郭が一致しない場合は要確認とする。
- `height_m` は地面からの高さ。標高、不明値、階数、表示用の仮置きを混同しない。
- 出典manifestには提供元、URL、資料日・取得日、ライセンス、加工内容、合成／実データの区分を残す。
- 現地調査では写真の確認・階数の観察と、実際に計測した高さを区別する。
- 写真原本は配信用GeoJSONに埋め込まず、建物IDから参照する。

## 参照

- [Codex Cloudの公式案内](https://learn.chatgpt.com/docs/cloud)
- [環境の作成・保存・HTTP Preview](https://learn.chatgpt.com/docs/environments/cloud-environments)
- [Issue #81](https://github.com/nuance-sudo/buri-hackathon/issues/81)
- [既存の地図・建物調査](gtfs-map-buildings.md)
- [Viteの開発サーバー設定](https://vite.dev/config/server-options)

準備コミットで確認したコマンドと結果、Cloud側の登録状態はIssue #81の作業記録に追記する。
