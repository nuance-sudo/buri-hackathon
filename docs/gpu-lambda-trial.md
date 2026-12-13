# GPU Lambda で予測とイベント分類を 1 回試す

[#14](https://github.com/nuance-sudo/buri-hackathon/issues/14) の東京での技術検証。対象は [#27](https://github.com/nuance-sudo/buri-hackathon/issues/27) と [#31](https://github.com/nuance-sudo/buri-hackathon/issues/31) の推論だけ。[ハンドラー](../tools/gpu_lambda/app.py) は固定の合成入力に限定し、実データ・外部 API・学習・公開 URL・定期実行は使わない。

## 検証内容

[Lambda Managed Instances の GPU 対応](https://docs.aws.amazon.com/lambda/latest/dg/lambda-managed-instances-gpu.html) を使い、同じ実行環境に両モデルを保持する。[CloudFormation](../tools/gpu_lambda/smoke.yaml) は G6.xlarge（NVIDIA L4、24 GB）のみを許可する。東京の EC2 オンデマンド G/VT 枠がちょうど 4 vCPU の場合に限り、1 台分の試験を行う。実行環境あたり同時 1 リクエスト。東京で確認した自動公開版の最小実行環境数は 1 で、呼び出す前から GPU の費用が発生しうる。モデルをイメージに同梱して関数からの外部通信を不要にする。実行ロールにはデータアクセス権限を付けず、容量プロバイダーには専用の [オペレーターロール](https://docs.aws.amazon.com/lambda/latest/dg/lambda-managed-instances-getting-started.html) を使う。診断には呼び出し結果と CloudFormation のイベントを利用する。

- [Chronos-3 Base](https://huggingface.co/amazon/chronos-3-base) で 2 地点の過去 168 時間から 24 時間を予測する。各地点の分位点ごとの形状と有限性を確認し、中央値の先頭 3 時間を返す。
- [Strands Decider 2B](https://huggingface.co/StrandsAgents/strands-decider-2B-qwen3.5-v1-2610) と [Qwen3.5-2B-Base](https://huggingface.co/Qwen/Qwen3.5-2B-Base) で日本語の架空の試合告知を分類する。会場と参加形式の選択値・信頼度を返す。期待は indoor と seated。2 つの推論は独立しており、人流予測への改善効果は測らない。
- [イメージ](../tools/gpu_lambda/Dockerfile) は AWS 提供の GPU 用 PyTorch ベースをダイジェストで固定する。[重みの取得](../tools/gpu_lambda/models.py) はビルド時だけ。モデルの版と主な重みのハッシュを照合する。実行時は CUDA とネイティブ BF16 を必須とする。

## 配備前の確認

[GPU 試験の自動撤収と通知](gpu-guard.md)の第 2 版を先に設定する。監視または確認済みメール購読がない場合、run-once は GPU 起動前に停止する。check はこれまでどおりアカウント、枠、ネットワーク、ローカルイメージだけを確認する。

以下はリポジトリのルートで実行する。ローカルの合成テストは Docker、重み、認証情報なしで実行できる。既存の make verify-emulator は分析 API の試験で、GPU や容量プロバイダーの起動は検証しない。

```sh
.venv/bin/python -m pytest -q tools/loop/tests/test_gpu_lambda.py tools/loop/tests/test_gpu_trial.py
bash -n tools/gpu_lambda/trial.sh
aws cloudformation validate-template --region ap-northeast-1 --template-body file://tools/gpu_lambda/smoke.yaml
```

Linux x86_64 の Docker でビルドする。SageMaker Studio の Docker プロキシでは次の指定を使う。通常の Linux Docker ではネットワーク指定を外す。モデル、CUDA と依存ライブラリが大きいため空き容量に注意する。

```sh
DOCKER_BUILDKIT=0 docker build --network sagemaker -t toyama-gpu:smoke tools/gpu_lambda
aws sts get-caller-identity --region ap-northeast-1
tools/gpu_lambda/trial.sh check
```

[試験スクリプト](../tools/gpu_lambda/trial.sh) の実行前に、承認済みの 12 桁のアカウント番号を EXPECTED_ACCOUNT に設定する。check は書き込みを行わない。東京の EC2 オンデマンド G/VT 枠（L-DB2E81BA）が 4 vCPU と一致しなければ、4 を超える場合も終了コード 3 で止まる。利用中の G/VT があると残り枠が不足することがある。申請受理だけでは起動できない。デフォルト VPC のうち G6.xlarge の提供がある AZ の既定サブネットを使う。実際の空き容量、権限、イメージの起動時間は実機で確認する。

### 4 vCPU での事前確認

2026 年 12 月 13 日の初回試験では、EC2 の枠が 4 vCPU に増えた後も、Lambda の容量プロバイダーに MaxVCpuCount を 4 と指定すると推奨下限を下回るという理由で作成が拒否された。これは関数の作成前で、モデルや GPU メモリの不足は確認されていない。

[GPU の利用枠](https://docs.aws.amazon.com/lambda/latest/dg/lambda-managed-instances-gpu.html) と [容量プロバイダーの設定](https://docs.aws.amazon.com/lambda/latest/dg/lambda-managed-instances-capacity-providers.html) を確認し、再試験では任意の MaxVCpuCount を省略した。EC2 の枠を変更せず、東京で容量プロバイダーが Active になることを確認した。Lambda 側の既定値は 400 vCPU であり、スタック単体では 1 台に制限できない。手動で直接配備しない。スクリプトは開始時・関数の追加直前・各呼び出し直前に EC2 枠を再確認する。試験中に枠を変更しないこと。

### 公開版の選択と実測

CloudFormation で関数を作ると [`$LATEST.PUBLISHED` が自動で作成される](https://docs.aws.amazon.com/lambda/latest/dg/lambda-managed-instances-version-publishing.html)。再試験ではこの版が 1 台を確保して Active になり、別途追加した番号付き版は Pending のままだった。この間に CloudTrail で追加の起動要求が VcpuLimitExceeded で拒否されたことを確認した。番号付き版の待機中に元の試験処理を止め、イメージのダイジェスト、所有タグ、利用枠を照合して自動公開版だけを 1 回呼び出した。試験スクリプトも同じ版を直接指定するよう変更した。

2026 年 12 月 13 日の東京での合成入力による単発試験は HTTP 200。NVIDIA L4 でモデル読み込み 13.300 秒、Chronos 2.419 秒、Decider 0.172 秒、ハンドラー内合計 15.890 秒。PyTorch の GPU メモリ使用量のピークは 4,769.62 MiB。2 地点・各 103 分位点・24 時間の予測値すべてが有限で、試合告知は indoor と seated に分類された。

この合計時間に GPU の空き待ちや環境の準備は含まれない。東京の 2 つの AZ で一時的に G6.xlarge の空きがなく、関数作成の開始から完了まで約 9 分 36 秒かかった。継続運用の所要時間、実データの予測精度、分類精度は未評価。

## 費用と実行

[東京の EC2 料金表](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/ap-northeast-1/index.csv) の Linux 共有オンデマンド G6.xlarge（SKU ZEHXGXZKA86RDSNK）は 2026-12-13 確認時に 1.1672 USD/時。[管理料 9.75%](https://aws.amazon.com/about-aws/whats-new/2026/11/aws-lambda-gpu-managed-instances/) を加えて約 1.28 USD/時。インスタンスが 15 分なら約 0.32 USD。起動・停止、リクエスト、ECR 保管なども見込む。請求の上限ではない。[ADR 0008](adr/0008-aws-hackathon.md) の月 1,000 円目標と AWS Budgets の通知先・閾値を確認し、課金の承認後にだけ run-once を実行する。通知は自動停止を保証しない。

```sh
tools/gpu_lambda/trial.sh run-once
```

最初に出力された toyama-gpu- で始まる一意名を控える。最初は ImageUri を空にして容量プロバイダー・ロール・セキュリティグループだけを作成する。作成成功後に一時 ECR へ転送し、ダイジェストで固定した ImageUri を渡して同じスタックに推論関数を追加する。新規の専用ロールを作るため CAPABILITY_IAM が必要。GPU の確保待ちは 30 分まで。確保後 10 分で警告、15 分で撤収を要求する。関数追加からの全体上限は 45 分とし、イメージ転送と終了処理は別に扱う。関数の自動公開版 `$LATEST.PUBLISHED` を指定し、起動待ちのスロットリング等は最大 24 回まで再試行する。推論失敗は再実行しない。結果は .artifacts/gpu/ の試験名別フォルダーに保存する。モデルの初回ロード、推論時間と GPU メモリを記録する。イメージ取得・環境準備を含む時間は別に確認する。

## 停止と復旧

正常終了、失敗、割り込み時にスタックの所有タグを確認して削除する。更新中ならキャンセルを 1 回要求し、ロールバックやクリーンアップの終了を待つ。撤収時の状態確認は約 15 分を上限にする。スタックの消滅を確認した後だけ今回の ECR を削除する。消滅を確認できない場合は、復旧に必要なイメージを残して異常終了する。応答を失った場合も試験名と TrialId タグを照合する。強制終了や認証切れで撤収に失敗した場合は、次の手順で確認する。

1. 東京の CloudFormation と ECR で控えた試験名を探す。タグ TrialId が .artifacts/gpu/ の同名フォルダー内の owner と一致することを確認する。他のリソースには触れない。
2. 試験スタックを削除する。DELETE_FAILED ならイベントの理由を確認し、必要な権限を復旧して削除を再試行する。関数と容量プロバイダーの消滅、EC2 の終了を確認する。停止完了まで課金が続く可能性がある。
3. 専用 ECR の試験イメージとリポジトリを削除する。予算通知と実際の請求を確認する。枠の緩和は試験用リソースと別に残る。
