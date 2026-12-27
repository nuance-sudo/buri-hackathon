# 「勘ぶり。」の開発手順

## 作業を始める

1. README で企画と非目標、ADR 0008 で現行の設計方針と未確認事項を確認する。前回セッションの背景は引き継ぎを参照する。 [README.md](README.md) · [ADR 0008](docs/adr/0008-aws-hackathon.md) · [HANDOFF.md](HANDOFF.md)
2. 作業対象の Issue 本文・コメントと依存タスクを確認し、受入条件と対応する検証を決める。設計を変更する場合は ADR と該当 Issue に根拠を残す。 [GitHub Issues](https://github.com/nuance-sudo/buri-hackathon/issues)
3. 実装後はローカルで再現し、受入条件に対応する検証を実行する。失敗時は終了コード・ログ・再現手順を確認し、原因を修正して同じ検証を再実行する。

## 意思決定の記録

- 実装中、ユーザーの指示にない好みを反映したり、指示にない設計上の判断をしたりするたびに、決めた内容と検討した代替案を作業ごとのリストに追記する。
- 作業完了時に、各判断と検討した代替案を対応づけて、ユーザーに一覧で提示する。

## Git に含めない成果物

Git に含めないユーザー向け成果物（調査メモ、HTML レポート、画像など）は、全 worktree 共通でメイン作業ディレクトリ直下の `walkthrough/` に保存する。`git worktree list --porcelain` の最初の `worktree` 行でメインのパスを確認し、必要に応じて保存先を作成する。成果物は Git に含めず、保存先をユーザーに伝える。既存のツール出力や開発用キャッシュは従来の場所を使う。

## UIを設計するとき

画面の使い方を変えるときは、実装前に「誰が、何に困り、次に何を決めたいか」を一文で共有する。依頼やIssueに書いてあればそのまま使う。足りない背景は[利用場面](docs/personas-and-use-cases.md)の該当箇所から補い、仮説と分かるようにする。

> 例　試験出店を考える人が、一度の下見では曜日や時間帯の違いをつかめず、次に調べる場所と時間を絞りたい。

開発担当にはこの一文と受入条件・制約を渡す。まず複数の利用者に共通する判断を支える画面を考え、ペルソナの設定だけから専用画面や操作手順を決めない。この段階で模擬評価や追加の資料作成は不要。

## 任意のペルソナテスト

ユーザーが模擬評価を依頼したときだけ、[「勘ぶり。」のペルソナテスト](.agents/skills/toyama-persona-test/SKILL.md)を使う。通常の画面変更、PR作成、`make verify`、CIでは実行しない。

- `$toyama-persona-test` で変更に関係する1役を試す。例は「店長だけ、スマホで」。
- `$toyama-persona-test 全員` で出店担当・店長・市職員の3役を試し、比較レポートを残す。

## 検証コマンド

PR の検証範囲は [CI の選び方](docs/loop-harness.md#pr-の検証範囲) を参照する。入力の言い換えは評価データ、計算や状態遷移は単体テストに追加する。Playwright は画面・通信・複数操作の連携に使い、主要な利用経路や誤更新防止に必要なものに `@smoke` を付ける。既存の検証と重複しないか確認する。

意図判定・条件抽出の方式比較は [Stickler による v3 評価](docs/stickler.md) を標準とする。`npm run conversation:eval -- --extraction` で自動採点する。新しい分類器は共通 JSONL で `conversation:stickler -- --intent` に渡す。調整50問で閾値を固定し、最終100問で再調整しない。模擬・実測、一次判定・タスク成功を分けて報告する。

会話地図の一般操作は [`generated`](docs/conversation-eval.md#会話地図で目的を達成できるか) を使う。まず `npm run conversation:scenarios -- --family generated --trials 1` で固定発話と画面操作を確認する。試食・下見の `regression` は旧ケースの再現用。意図判定・条件抽出用の `kanburi-ja-2` / `kanburi-ja-3` とは別に扱う。

文書の変更は、リポジトリのルートで以下を実行する。直近のベースブランチを取得し、コミット済みの差分と作業ツリーの差分をそれぞれ確認する。新規ファイルの空白検査はコミット前にステージして `git diff --cached --check` を実行する。追加・変更した相対リンクの参照先を確認し、Issue の受入条件と文書の該当箇所を照合する。

```sh
git fetch origin main
git status --short
git diff --check origin/main...HEAD
git diff --check HEAD
```

検証は 4 段階で進める。Stage 1 は合成 fixture の高速ループで、CI でも実行する。AWS 連携の変更は Stage 2 の AWS Emulator で確認し、Stage 3 は #14 で実 AWS の接続先と認証を明示的に切り替え、Stage 4 は #15 で会場端末を使って展示の操作と表示を確認する。新規有料リソースは事前承認後に作成する。 [ハーネスの使い方](docs/loop-harness.md) · [実環境の統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14)

| コマンド | 役割 |
| --- | --- |
| `make setup` | ローカルの依存関係を準備する |
| `make up` / `make down` | ローカルサービスを起動・停止する |
| `make seed` / `make reset` | 固定 fixture を投入し、ローカル検証の状態を戻す |
| `make verify` | クラウド認証なしで pytest・Vitest・Playwright と React 一覧のビルドを実行する |
| `make verify-check-failure` | 意図的な失敗を検知し、終了コード・ログ・画像・トレースの保存を確かめる |
| `make logs` | 直近の検証と手動起動のログを表示する |
| `make setup-emulator` | Stage 2 の Python・TypeScript CDK・ルート npm 依存関係を準備する。Emulator 本体は公式パッケージから別途用意する |
| `make verify-emulator` | Emulator を一時起動し、分析 API スタックの CDK synth・配備・未投入 503・S3 版切替を検証する |
| `make logs-emulator` | 直近の Stage 2 の終了コードと各ステップのログを表示する |

個別の `lint`、`test`、`integration`、`e2e`、`eval`、`screenshot` ターゲットは今後の候補。現時点のスクリーンショットは `make verify` と `make verify-check-failure` が成果物に保存する。

## ローカル開発の制約

Stage 2 は Linux のネイティブ実行を前提とする。`AWS_EMULATOR_BIN` または PATH で実行ファイルを指定できる。導入手順、確認済みのバージョン、公式 Skill はスパイクの記録を参照する。 [AWS Emulator の導入と互換性スパイク](docs/aws-emulator-spike.md) · [API 契約](docs/api-contract.md) · [ADR 0004](docs/adr/0004-analytics-api-and-s3-snapshot.md)

- 実装言語は原則 TypeScript を使う。Chronos の検証など TypeScript に適切な公式 SDK・ライブラリがない領域では Python を使う。旧 Fabric 用の独立実装と合成入力の照合は維持する。 [ADR 0001](docs/adr/0001-project-foundation.md) · [ADR 0003](docs/adr/0003-data-contract-and-local-adapter.md)
- AWS にアクセスするローカル処理では、親プロセスの `AWS_*` を破棄し、その回の専用資格情報と CA を使う。STS が `000000000000` を返すことを確認し、ループバック以外の宛先を拒否する。認証情報は Git に登録しない。 [Emulator #2](https://github.com/nuance-sudo/buri-hackathon/issues/2)
- 自動検証には決定的な合成 fixture を用い、実データのサンプルと分けて保存する。地図の E2E は時刻・カメラ・画面サイズを固定し、外部タイルに依存しない地図を使う。 [人流調査 #4](https://github.com/nuance-sudo/buri-hackathon/issues/4) · [PULSE #10](https://github.com/nuance-sudo/buri-hackathon/issues/10)
- まちナビのコードは主催者の回答を確認してから流用を判断する。実データを追加するときは先に利用条件を確認し、加工・公開・再配布に必要な条件を記録する。 [データ利用の確認事項](docs/adr/0001-project-foundation.md#未確認事項)

## PR の完了条件

- 各受入条件に対応する変更箇所と検証結果を記録する。
- 実際に実行したコマンド、成功・失敗の結果、検証できなかった項目と理由を記録する。失敗の調査に必要なログや終了コードを残す。スクリーンショットは画面の受入条件を検証するときに添付する。
- 残った未確認事項と今回の設計変更を記録する。アプリの受入条件は、対応するローカル検証の成功を確認して完了とする。

<!-- OPENWIKI:START -->

## OpenWiki

This repository has a generated `openwiki/` evidence index. It is optional just-in-time context, not required startup reading.

- Do not enumerate, preload, or search wikis at task start. Use retrieval when the user asks for it, when unfamiliar architecture or dependency behavior materially affects the task, or when source inspection leaves an important uncertainty. Stop once the question is grounded.
- When those conditions apply and OpenWiki retrieval tools are available, use `openwiki_search` for just-in-time context and `openwiki_read` for the relevant complete sections. If search returns `workspace_required`, ask which listed workspace to use and retry with its ID.
- Use `openwiki_list_workspaces` or `openwiki_list_wikis` when workspace membership itself needs to be discovered.
- If the retrieval tools are unavailable, read `openwiki/quickstart.md` and follow its links to the relevant pages.
- Treat source code and tests as authoritative. A brief's unknowns and review items are verification gaps, not automatic requirements.
- Prefer the narrowest quiet validation that proves the changed behavior. Preserve complete failure output.

Use the repository's documented maintenance process to refresh generated pages after source changes. Check its configuration and completed runs before relying on automatic updates. Do not hand-edit generated OpenWiki pages unless explicitly asked; prefer updating source code/docs and letting OpenWiki regenerate.

<!-- OPENWIKI:END -->
