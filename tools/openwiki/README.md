# Codex 起動時の OpenWiki 更新

SageMaker Studio の `~/buri-hackathon` と隣の専用 worktree で、Codex の開始・再開時に非同期で実行する。GitHub でマージした後、次のセッションで反映する。初期化は不要。Codex 終了時にバックグラウンド処理が中断されることがある。

## 設定

Linux、Bash、Git、jq、flock、Node.js 22、OpenWiki 0.11.0、GitHub CLI を使う。origin はこのリポジトリの HTTPS URL とし、gh で push・PR 作成、OpenWiki で ChatGPT ログインを済ませる。設定はローカルにコピーする。スクリプト変更後は差分を確認して再コピーする。

```sh
install -d -m 700 ~/.codex/buri-openwiki
install -m 600 tools/openwiki/{session-start.sh,update.sh,limit.cjs,offline.py} ~/.codex/buri-openwiki/
# 既存の hooks.json がある場合は SessionStart の項目だけ手動で統合する
(set -C; umask 077; cat tools/openwiki/hooks.json > ~/.codex/hooks.json)
```

Codex を起動し、`/hooks` で SessionStart のコマンドを確認して信頼する。次回開始時から有効になる。停止するときも `/hooks` を使う。

## 動作と復旧

- 最新の origin/main で、前回成功した gitHead から openwiki/ 以外に変更がある場合だけ生成する。実行中の手動生成や同じリポジトリの並行実行を避ける。
- 専用 worktree で `openwiki code --update --print` を実行する。ChatGPT の gpt-6.2-sol を指定する。生成は最大60分、ChatGPT 通信は1回180秒、同一 main コミットにつき100回まで。失敗も数え、同じコミットで生成を自動再試行しない。
- 完了記録と差分を検査して codex/openwiki-auto に通常 push し、main 向けの PR を作成する。既存 PR の更新時も main 上の Wiki を起点にし、前回の自動コミットを親に加える。手動編集のあるブランチでは停止する。マージは人が行う。
- ログと試行記録はメインの `.git/openwiki-auto/` にある。失敗時は update.log の worktree を確認し、必要な作業を保全する。手動での調査後、新しい main コミットで再開する。認証エラーなら先に再ログインする。
- ローカル検証は `bash tools/openwiki/test-hook.sh`。一時 Git リポジトリとスタブを使い、外部通信は行わない。

同じ main で中断した処理を再実行する場合、ログと残った worktree を確認し、原因を解消してから以下を実行する。次の起動時に新しい worktree で生成をやり直す。既存の通信回数は引き継ぐ。手動で閉じた PR は同じ内容では再作成しない。

```sh
touch "$(git rev-parse --git-common-dir)/openwiki-auto/$(git rev-parse origin/main).resume"
```

## オフライン版を開く

自動更新 PR の作成・更新後、メイン作業ディレクトリの `walkthrough/OpenWiki.html` をブラウザで開く。HTML にはグラフ、本文、JavaScript、日本語フォントを埋め込む。Git には含めない。既にダウンロードしたコピーは、更新後にもう一度ダウンロードする。

- PR 作成直後はその PR の Wiki を使う。main に Wiki だけの変更が入ったときも、次の開始時に HTML を更新する。手元の未コミット変更は取り込まない。
- 同じ Wiki で HTML が残っていれば再出力を省く。出力に失敗しても以前の HTML と作成済みの PR は残る。ログを確認し、原因を解消すると、次回開始時に同じ Wiki から HTML だけ再試行できる。
- Python 3.10 以上、FontTools の `pyftsubset` と Brotli、tar が必要。既存の `walkthrough/openwiki-view/vendor/` を利用する。新しい環境では、ここに Noto Sans JP の `NotoSansJP-VF.ttf` と `OFL.txt`、以下の npm パッケージ内のファイルを用意する。OpenWiki 0.11.0 の出力に記載されたハッシュと照合する。

| パッケージ | vendor からの相対パス |
| --- | --- |
| force-graph@1.49.5 | force-graph/dist/force-graph.min.js |
| marked@12.0.2 | marked/marked.min.js |
| dompurify@3.4.12 | dompurify/dist/purify.min.js |
| mermaid@11.16.0 | mermaid/dist/mermaid.min.js |

手動で初期化した Wiki を確認する場合は、メイン作業ディレクトリで以下を実行する。現在のファイルを使い、Git への書き込みやモデルの呼び出しは行わない。

```sh
python3 ~/.codex/buri-openwiki/offline.py openwiki walkthrough/openwiki-view/vendor walkthrough/OpenWiki.html
```
