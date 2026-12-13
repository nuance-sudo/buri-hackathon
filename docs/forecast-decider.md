# 日本語のイベント告知を CPU で分類する

[#31](https://github.com/nuance-sudo/buri-hackathon/issues/31) の予定表を補うための動作確認。告知文から「会場の環境」と「参加形式」を選ぶ。テストは合成データのみを使う。人流予測、モデルの学習、外部 API の呼び出しは行わない。

## 環境を準備する

Linux x86_64、Python 3.13、uv を使用する。リポジトリのルートで以下を実行する。

```sh
tools/forecast/decider_cpu.sh setup
tools/forecast/decider_cpu.sh smoke
```

- [準備スクリプト](../tools/forecast/decider_cpu.sh) は [CPU 用の依存関係](../tools/forecast/requirements-decider-cpu.txt) を専用の `.artifacts/decider/env` に入れる。初回はパッケージと重みをダウンロードする。モデルを置く `.artifacts/decider/hf` は約 4.5 GiB、専用環境は約 1.1 GiB。uv のキャッシュと作業領域も別途必要。
- 2 回目以降は `smoke` のみで実行できる。モデルの取得を無効にしてローカルの重みを読み、4 件を順番に処理する。GPU、AWS 認証、OpenAI API キーは不要。サーバーを常駐させない。
- [Strands Decider 0.4.0](https://pypi.org/project/strands-decider/0.4.0/) と [2B Qwen3.5 v1](https://huggingface.co/StrandsAgents/strands-decider-2B-qwen3.5-v1-2610) を使用する。[Qwen3.5-2B-Base](https://huggingface.co/Qwen/Qwen3.5-2B-Base) の版も固定し、読み込み前にアダプターの provenance.json と照合する。どちらのモデルも Apache-2.0。重みは Git に追加しない。
- [公式の実行手順](https://github.com/strands-labs/strands-decider/blob/main/docs/inference.md) は CPU に対応する。今回の環境では標準の CPU 読み込みで本体を float32 に展開すると重みだけで約 7 GiB 必要になる。[実験コード](../tools/forecast/decider_smoke.py) は 0.4.0 の内部メソッドを上書きした専用クラスで bfloat16 のまま読み込む。インストール済みライブラリは変更しない。標準設定との数値差は未検証。メモリに収まりきらないと重みの再読み込みが増え、CPU によっては演算も遅い。バージョン変更時には再検証する。

## 結果の読み方

[合成告知](../tools/forecast/decider_cases.json) の state だけをモデルに渡す。setting は indoor、outdoor、covered、unknown の 4 択。format は seated、walk_in、unknown の 3 択。資料に明記されない場合は unknown を選べるようにする。出力 JSON の matched は両方の正解と一致した件数。load_seconds は初期読み込み、seconds は各告知の 2 問をまとめて処理した秒数。分類の不一致は結果に残し、読み込みや出力形式の失敗と区別する。

合成例が少なく、いずれも記載が明確なため、実在の行事での精度は分からない。実データで比較する場合は公表・取得の時刻を保存し、予測の締切時点で分かっていた資料だけを使う。同一イベントの別日や改訂版を独立した事例と数えず、会場の固定情報だけを使った分類とも比較する。参加形式をそのまま来場者の増減に換算しない。

## OpenAI Decisions API と比較する準備

```sh
python3 -m tools.forecast.decider_smoke --requests
```

標準ライブラリだけで、同じ告知と設問を使う [Decisions API](https://developers.openai.com/api/docs/guides/decisions) のリクエスト本文を 1 行 1 件の JSON で標準出力に書く。各行は `gpt-6-luna` に対する 2 個の choice 質問を含む。告知 ID と正解は含めない。API 送信処理は用意していない。比較時は処理時間と正解率に加え、情報不足を正しく不明にできるかを調べる。API の拒否や通信エラーは分類上の不明と区別する。

Stage 1 では [合成テスト](../tools/loop/tests/test_decider_cases.py) が、正解と予測の照合、選択肢の範囲、リクエスト本文の一致を検証する。重みや ML パッケージは不要。

```sh
.venv/bin/python -m pytest -q tools/loop/tests/test_decider_cases.py
```
