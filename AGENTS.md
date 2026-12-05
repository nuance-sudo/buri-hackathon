# TOYAMA PULSE の開発手順

## 作業を始める

1. README で企画と非目標、ADR で設計方針と未確認事項を確認する。前回セッションの背景は引き継ぎを参照する。 [README.md](README.md) · [ADR 0001](docs/adr/0001-project-foundation.md) · [HANDOFF.md](HANDOFF.md)
2. 作業対象の Issue 本文・コメントと依存タスクを確認し、受入条件と対応する検証を決める。設計を変更する場合は ADR と該当 Issue に根拠を残す。 [GitHub Issues](https://github.com/nuance-sudo/buri-hackathon/issues)
3. 実装後はローカルで再現し、受入条件に対応する検証を実行する。失敗時は終了コード・ログ・再現手順を確認し、原因を修正して同じ検証を再実行する。

## 検証コマンド

文書の変更は、リポジトリのルートで以下を実行する。直近のベースブランチを取得し、コミット済みの差分と作業ツリーの差分をそれぞれ確認する。新規ファイルの空白検査はコミット前にステージして `git diff --cached --check` を実行する。追加・変更した相対リンクの参照先を確認し、Issue の受入条件と文書の該当箇所を照合する。

```sh
git fetch origin main
git status --short
git diff --check origin/main...HEAD
git diff --check HEAD
```

合成 fixture のハーネスで使えるコマンドは以下のとおり。アプリの開発が進んだら、利用できるターゲットをチェックアウトしたブランチの Makefile と対象 Issue で確認する。 [ハーネスの使い方](docs/loop-harness.md) · [ハーネスと CI #3](https://github.com/nuance-sudo/buri-hackathon/issues/3)

| コマンド | 役割 |
| --- | --- |
| `make setup` | ローカルの依存関係を準備する |
| `make up` / `make down` | ローカルサービスを起動・停止する |
| `make seed` / `make reset` | 固定 fixture を投入し、ローカル検証の状態を戻す |
| `make verify` | 実 AWS・Fabric の認証なしで pytest・Vitest・Playwright を実行する |
| `make verify-check-failure` | 意図的な失敗を検知し、終了コード・ログ・画像・トレースの保存を確かめる |
| `make logs` | 直近の検証と手動起動のログを表示する |

個別の `lint`、`test`、`integration`、`e2e`、`eval`、`screenshot` ターゲットは今後の候補。現時点のスクリーンショットは `make verify` と `make verify-check-failure` が成果物に保存する。

## ローカル開発の制約

AWS Emulator の検証手順、検証対象のバージョン、公式 Skill はスパイクの記録を参照する。 [AWS Emulator の導入と互換性スパイク](docs/aws-emulator-spike.md)

- AWS にアクセスするローカル処理では、専用のダミー資格情報とローカルのエンドポイントを明示する。ローカルのエンドポイントが未設定の場合は処理を中断し、実 AWS へのフォールバックを防ぐ。実 AWS・Fabric の統合検証は明示的に切り替えた環境で実行する。認証情報は Git に登録しない。 [Emulator #2](https://github.com/nuance-sudo/buri-hackathon/issues/2) · [実環境の統合 #14](https://github.com/nuance-sudo/buri-hackathon/issues/14)
- 自動検証には決定的な合成 fixture を用い、実データのサンプルと分けて保存する。地図の E2E は時刻・カメラ・画面サイズを固定し、外部タイルに依存しない地図を使う。 [人流調査 #4](https://github.com/nuance-sudo/buri-hackathon/issues/4) · [PULSE #10](https://github.com/nuance-sudo/buri-hackathon/issues/10)
- まちナビのコードは主催者の回答を確認してから流用を判断する。実データを追加するときは先に利用条件を確認し、加工・公開・再配布に必要な条件を記録する。 [データ利用の確認事項](docs/adr/0001-project-foundation.md#未確認事項)

## PR の完了条件

- 各受入条件に対応する変更箇所と検証結果を記録する。
- 実際に実行したコマンド、成功・失敗の結果、検証できなかった項目と理由を記録する。失敗の調査に必要なログや終了コードを残す。スクリーンショットは画面の受入条件を検証するときに添付する。
- 残った未確認事項と今回の設計変更を記録する。アプリの受入条件は、対応するローカル検証の成功を確認して完了とする。
