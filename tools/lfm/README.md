# 勘ぶり。の会話履歴から操作を選べるか

2026-12-25 に `main` の `57f8b46` を基点にした独立実験。公開アプリと分析 API には組み込んでいない。[Strands Decider の記事](https://strandsagents.com/blog/strands-decider-point-dont-write/) を参考に、実行できる操作をコードで作り、小型モデルに 1 つ選ばせた。

**今回は地図の自動更新への採用を見送る。** 合成 32 問のうち、操作を求める 27 問で正解を候補に含められたのは 26 問。その 26 問から通常の並びで正解を選べたのは Q4 で 8 問、Q8 で 6 問だった。次は同じ候補を Decisions に渡して選択だけを変えると、どこまで改善するかを確認できる。

## まず 1 問を追う

12 月 24 日 11 時のマルート前を表示し、同じ条件で富山駅北口に移る。ここで「どっちが多い？」と聞く。[2 問目](cases.mjs) の通常の候補と、Q4_K_M の実際の選択は次の通り。

| 英字 | 操作 | 判定 |
| --- | --- | --- |
| A | 富山駅北口の通過数を表示 | |
| B | マルート前と富山駅北口を比較 | 期待する操作 |
| C | 前日の通過数を表示 | |
| D | 12 月 23 日と 12 月 24 日を比較 | |
| E | 候補なし・対象不明のため確認 | モデルの選択 |

同じ履歴で「その比較」と聞くと B を選んだ。「どっちが多い？」のまま候補の説明の順序を固定し、英字を E から A に逆に振ると、B に移った 2 日間の比較を選んだ。英字が必ず 1 文字返っても、対象を取り違える。

## 実験条件と結果

[候補生成](choices.mjs) は発話を参照せず、最大 8 件の履歴を使う。直近の手動変更から先が対象で、クリア時は呼び出し側が履歴を作り直す。地点だけ、日だけ、時刻だけが変わった場合の比較候補を作る。比較中は 2 地点を保つ前日への変更や 30 代への絞り込みも候補になる。4 地点、12 月 1〜24 日、時刻別実績、限定した年代だけを扱う試作。32 問は作成時に決めた正解を持つ合成問題で、1 問ごとに履歴を与え直す。公開ログ、v3 の最終 100 問、会話完遂の最終 80 会話は使用していない。

| LFM2.5-350M | 通常の正解 | 正解候補を選択 | 必要な確認 | 誤った操作を選択 | 初回 | 読み込み後の中央値 / 95%点 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Q4_K_M | 12/32 | 8/26 | 4/5 | 5/32 | 3,172 ms | 763 / 1,745 ms |
| Q8_0 | 10/32 | 6/26 | 4/5 | 4/32 | 2,506 ms | 1,906 / 3,543 ms |

- [Stickler 1.1.0 で操作 ID を完全一致採点](../stickler/lfm.py)。必要な確認 5 問を含む。最後の「最初と今の場所、昨日の18時ならどっちが多かった？」は正解の複合操作が候補に入らない。ここで確認を選ぶと誤操作は避けられるが、正解には数えない。地図には書き込まない。
- x86_64 の共有 CPU、Node.js 24、[llama.cpp b13710](https://github.com/ggml-org/llama.cpp/releases/tag/b13710)、2 スレッド。温度 0、seed 42、プロンプトの再利用を無効にし、許可した英字だけを 1 トークン出力。ローカルで `POST /choose` を送ってから JSON を読み終えるまでを測定。各条件の先頭 1 件が重みの読み込みを含み、残り 31 件で中央値と 95%点を算出。各問各条件 1 回。負荷を揃えた速度比較、AWS 上の性能、画面の表示時間、会話完遂率は未測定。
- 次の表は同じ問題の通常時と変更後で、選択した**操作**が変わるかを調べたもの。計 6 条件 × 32 問。同じ英字を選んでも操作が違えば変化として数える。

| モデル | 変更内容 | 変更後の正解 | 選択が変化 | 両方正解 |
| --- | --- | ---: | ---: | ---: |
| Q4_K_M | 逆順にして上から A、B…と付け直す | 18/32 | 19/32 | 8/32 |
| Q4_K_M | 英字と操作を組にして順序だけ反転 | 20/32 | 21/32 | 7/32 |
| Q4_K_M | 説明の並びを保ち英字だけ反転 | 9/32 | 25/32 | 5/32 |
| Q8_0 | 逆順にして上から A、B…と付け直す | 15/32 | 26/32 | 4/32 |

## ローカルで再現する

リポジトリのルートで Linux x86_64、Node.js 24、Python 3.12、Bash、curl、tar と sha256sum を使用。初回は公開済みの推論エンジンと [LiquidAI の GGUF](https://huggingface.co/LiquidAI/LFM2.5-350M-GGUF/tree/657e078c94084481950a2d555a941481f715536b) を取得して SHA-256 を照合する。推論はローカルで完結する。重みの利用条件は同梱の `LFM-LICENSE` に従う。

```bash
python3 -m venv .artifacts/stickler-venv
export STICKLER_PYTHON="$PWD/.artifacts/stickler-venv/bin/python"
"$STICKLER_PYTHON" -m pip install -r tools/stickler/requirements.txt
node --test tools/lfm/*.test.mjs
bash tools/lfm/run-local.sh
```

[run-local.sh](run-local.sh) は `.artifacts/lfm/run.*/` に JSONL と集計結果を保存し、`walkthrough/` に閲覧用 HTML を作る。個別に採点する場合は、実行時に表示された結果ディレクトリ内の `Q4_K_M` を `dir` に指定する。結果の混在、件数不足、入力の並び替え、選択肢にない値は採点前に拒否する。

```bash
node tools/lfm/bench.mjs score "$dir/base.jsonl" "$dir/reverse.jsonl"
node tools/lfm/bench.mjs score "$dir/base.jsonl" "$dir/letters-only.jsonl" --letters-only
```

## Lambda Web Functions 用の ZIP を作る

Debian 13 で cmake、ninja-build、curl、ca-certificates、tar、gzip、zip、unzip、binutils、Node.js 24、g++-aarch64-linux-gnu（Arm64 ホストなら g++）を用意する。実行バイナリは静的リンクでビルドし、モデルごとに ZIP を分ける。

```bash
bash tools/lfm/build-arm64.sh .artifacts/lfm/arm64
bash tools/lfm/package.sh Q4_K_M
bash tools/lfm/package.sh Q8_0
```

`.artifacts/lfm/Q4_K_M.zip` と `Q8_0.zip` の展開後の合計はそれぞれ約 232.4 MiB と 375.4 MiB。[Web Functions の上限](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html) をパッケージ作成時に検査する。Lambda から渡された `AWS_LAMBDA_HTTP_ENDPOINT` で待ち受け、最初の有効な要求で内部の `llama-server` を起動する。実行環境内で 1 件ずつ処理する。公開アプリからの経路はない。[東京での配備・署名付き実測・撤収手順](aws.md) は費用承認後の別作業。

Arm64 バイナリを QEMU の Neoverse N1 で起動して確認した。ZIP の展開先で Node.js はホスト上、推論サーバーだけをエミュレートした。Q4 の 1 問目は推論の制限 25 秒を超えて HTTP 503 になった。検証用コピーで推論の制限を 110 秒に延ばし、ログを有効にすると、両方とも HTTP で応答し、x86_64 の 1 問目と同じ選択になった。配布用は 25 秒のまま。AWS 実機のコールドスタート、メモリと応答時間は別途検証する。

この実験で作った ZIP の SHA-256 を示す。再ビルドするとファイルの時刻などで ZIP のハッシュは変わる。モデル自体は取得時とローカル推論前に [重みのハッシュ](engine.mjs) と照合する。

```text
6efb15a08b496cc1ba0c0072b340b21cfb349ed4cd21826ee0a43a4c0ed10022  kanburi-lfm-q4-arm64.zip
d9097da3cc1aaf2f86efcb0b1a7a9560d7ce92555cb257bc4375cad7b978f6b2  kanburi-lfm-q8-arm64.zip
```

## 同じ候補を Decisions に渡す

候補と履歴、発話、共通の指示を固定する。LFM には英字 1 文字の指示と文法制約を追加し、Decisions には既存の `decisionBody` で構造化した質問を渡す。まずは外部通信のない入力生成だけを実行できる。

```bash
node tools/lfm/decisions.mjs requests
node tools/lfm/decisions.mjs requests --reverse
```

実測には `npm ci` と `npm run build` の後、専用の `CONVERSATION_PROFILE`、東京の `OPENAI_SECRET_ARN`、承認された 1 回の費用上限 `DECIDE_MAX_JPY` と 1 組の上限 `EVAL_MAX_JPY` を指定する。通常と逆順は各 32 回で別計画。両方の費用を見込む。計画と入力・実装が一致した場合だけ送信する。開始記録がある計画は再実行できない。途中失敗時は停止し、残予算を再確認する。経過時間は各回の Secrets Manager からの取得も含む。

```bash
set -euo pipefail
d=$(mktemp -d)
node tools/lfm/decisions.mjs freeze "$d/normal"
node tools/lfm/decisions.mjs freeze "$d/reversed" --reverse
# 承認済みの範囲で、計画の内容を確認してから実行する
node tools/lfm/decisions.mjs live "$d/normal" > "$d/base.jsonl"
node tools/lfm/decisions.mjs live "$d/reversed" --reverse > "$d/reverse.jsonl"
node tools/lfm/bench.mjs score "$d/base.jsonl" "$d/reverse.jsonl"
```
