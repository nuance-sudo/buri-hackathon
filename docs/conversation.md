# 「まちの動き」で質問を地図の条件に変換する

出店担当者、店長、市職員が地点と時間を選び直さずに比較を続けられるようにする。[ローカルで試す](loop-harness.md#まちの動きの会話地図) · [設計の判断](adr/0008-aws-hackathon.md#会話地図の判定と分析) · [#12](https://github.com/nuance-sudo/buri-hackathon/issues/12)

## どこから値を取るか

「富山駅と総曲輪の30代を12〜14時台の合計で比較」では、比較カードを選ぶだけでは条件がそろわない。次の順でカード、地図のピン、続く質問が同じ値を使う。

| 項目 | この質問で使う条件 | 決め方 |
| --- | --- | --- |
| 地点 | マルート前（09）、総曲輪フェリオ（17） | [地名と収録地点の対応](../apps/web/src/conversation/conversation.js)を使う。駅周辺全体の合計ではない。エリアの順位なら地域内の有効地点を使う。 |
| 日付 | 直前に確定した日と実測・予測の区別、初回は最新の実測日 | [日付の読み取り](../src/conversation/calendar.ts)で解釈した日を、分析 API が返した実測日・発行済みの予測日と照合する。 |
| 時間 | 12、13、14 時台の3枠 | [時刻の読み取り](../src/conversation/time.ts)で数字と接続語を確認する。「12時と14時」は2枠の比較。「1時間だけ」は出店時間の長さなので、探索する時間帯を引き継ぐ。 |
| 属性 | 推定30代 | 年代別明細のある版だけを使う。ない版では確認して「全体で」と続けられる。年代と性別の交差集計はできない。 |
| 集計 | 地点ごとの延べ通過数の合計 | 終了時台を含む。1枠でも欠測なら合計を出さない。計測された0件は含める。 |
| 表示 | 地点比較 | 入力中は候補だけを表示し、送信または候補の操作で初めて地図を更新する。 |

[OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions) を使うときは、同じリクエストで表示の種類、時刻の関係、集計方法を選ぶ。開始・終了の数値は文中の時刻から取る。選択肢に地図の座標、SQL、URL は含めない。時刻が曖昧なときや時刻の関係が矛盾するときは確認する。明示した合計や平均をモデルの解釈では上書きしない。集計指定のない明確な時間帯では、比較や推移の表示にモデルが選んだ合計・平均を使える。[設問と応答検査](../src/conversation/models.ts) · [照合](../src/conversation/interpret.ts)

[UI の契約](../src/conversation/contract.ts)で種類、地点 ID、収録日、時刻と範囲、属性、集計、ズーム量を検査する。前の質問から引き継ぐのは確定済みの条件と結果。質問に不足があれば分かった条件を次の返答まで別に保持する。「富山駅と総曲輪の30代を12時から合計で比較」なら「何時台まで集計しますか？」と尋ねる。「14時台まで」で12〜14時台の3枠がそろう。「14時のグラフ」なら新しい時刻指定として扱う。直前の出店候補が1つなら「そっち」でその地点を選べる。2地点のどちらか分からなければ聞き返す。「1位に戻って」は最後のランキングの条件で順位を引き直す。

![富山駅周辺で最少の地点を尋ねたときの確認。13時台を維持する。人流は富山市 AI カメラ人流データを加工、建物・道路は © OpenStreetMap contributors](images/conversation-clarify.png)

## 当日と普段を比べる

「総曲輪の50代を11時から16時までの合計で」から「普段の土曜日の平均」と続けると、同じ地点と推定年代で直前4回の土曜の5時間合計を平均する。「16時まで」は16時終了なので11〜15時台が対象になる。「16時台まで」なら16時台も含む6時間になる。

- [普段の平均](../src/conversation/usual.ts)は、選択日の7・14・21・28日前のうち、対象時間がすべてそろう日の実測から求める。地点ごとに有効日数を表示し、0件は含める。催事がなかった日だけに限定していない。基準が0件なら増減率は出さない。
- 「1時間あたり」を選ぶと、各日の合計を対象時間数で割ってから平均する。単位は直前の同じ時間帯から引き継ぎ、複数時間の「平均」で単位を決められない場合は合計か1時間あたりかを尋ねる。表示時に丸め、増減率の計算には丸める前の値を使う。
- 地図のピンは選択日の値を保つ。回答の表で当日と普段を比べ、「根拠と集計条件」で日別の値を確認できる。「条件」の「前週比」は7日前の実測だけと比べる。「普段と比較」で4週平均に切り替わる。

![合成データでの表示例。総曲輪フェリオの推定50代は、5時間合計が普段55.25件、当日80件](images/conversation-usual.png)

## 分析と表示

入力が止まってからローカルは220ミリ秒後、チーム版は700ミリ秒後に候補を取得する。入力中に分析は実行しない。送信時は再判定し、増減率、割合の試算、2時刻の差、1時間の出店候補、最少の地点など、カードだけで答えられない問いを分析に渡す。モデルの判断が定型表示でも、必須の比較軸を省略しない。

分析には質問、直近2件までの質問、確定条件、解釈した比較条件を渡す。Bedrock の [Converse](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html) で読み取り操作を1つ要求する。条件が決まった計算は [Nova の toolChoice](https://docs.aws.amazon.com/nova/latest/userguide/tool-choice.html) でツール名を指定し、必要な操作を引数の説明に書く。自由な解説では複数の候補から選ばせる。どちらも戻り値のツール名と操作が要求と一致するかを検証する。複数呼び出し、未知の操作、条件に合わない引数、モデルの自由文を結果として採用しない。

[共通ツール](../apps/web/src/conversation/read-tools.ts)は [#9 の API](api-contract.md) から同じ版で取得した地点・時別明細・電停への距離・発車予定を使う。地点比較、時系列、交通アクセスをブラウザで実行し、集計値から表と説明を組み立てる。通過数は来店人数を示さず、発車予定から乗降実績は分からない。任意の分析コードや一般的な調査依頼は実行しない。

![中央通り西口の298件の5％を切り上げた試食数。人流は富山市 AI カメラ人流データを加工、建物・道路は © OpenStreetMap contributors](images/conversation-estimate.png)

入力の変更、取り消し、手動操作、パネルを閉じたときは未完了の応答を破棄する。通信失敗、タイムアウト、検証エラーでは確定状態と会話を維持する。「条件」から手動操作でき、通常の PULSE・TRAM に戻れる。天候・催事との因果関係は推定しない。

## 再解釈の比較案

現在の実接続試験は、入力中と送信時に同じ設問で判定する。以下は未実装の案。入力中に得た結果を活用し、送信後に利用者が待つ時間と、意図に合わない地図操作を減らせるか調べる。

1. **候補を作る。** 1回目の Decisions とアプリの読み取りで操作候補を作り、Zod で型、範囲、許可した操作を検査する。入力文、確定条件、参照した履歴とデータの版がすべて一致すれば入力中の結果を再利用する。候補がなければ送信時に作る。
2. **意味を照合する。** 送信時の2回目の Decisions には質問、必要な会話の文脈、候補を渡す。地点、期間、属性、集計方法、比較軸ごとに「一致・不一致・情報不足」を選ばせる。「12時と14時」を連続3枠にした候補は、型が正しくても採用しない。明示された条件はアプリで優先する。「12時から」のように終了が書かれていなければ、終了時刻だけを聞き返す。
3. **解釈が割れた箇所だけを再検討する。** 文中に判断材料があるのに不一致が残る場合だけ、下の候補のどちらかを1回呼ぶ。例えば「前の週じゃなくて、同じ日の昼と夕方を比べたい」なら比較軸の候補と根拠の語句を短い JSON で返させる。昼と夕方の具体的な時刻は聞き返す。修正後も Zod と明示条件の照合を通し、決まらなければ地図を保つ。数値の集計は従来どおり共通ツールが担う。

### 比較するクラウドモデル

| 候補 | 選定理由と確認事項 |
| --- | --- |
| [Claude Haiku 5.5](https://platform.claude.com/docs/en/models/haiku-5-5/overview) | 短い条件抽出の第一候補。[Bedrock の日本向け推論](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-haiku-5-5.html)は東京・大阪で処理する。思考を無効にした設定から試す。 |
| [Amazon Ergo 1.0](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html) | 比較候補。東京からはグローバル推論を使う。推論の強度が固定なので、短い応答でも処理全体の時間と課金対象の出力を測る。 |

どちらも東京単独での推論ではない。実接続前に処理地域、費用、回数と送信範囲を確認する。現行の Nova 専用試験の接続設定と承認枠は流用しない。

同じ日本語の合成質問を使い、現行方式、意味照合を加えた方式、さらに各モデルで再解釈する方式を比べる。誤った地図更新、不要な聞き返し、再解釈による正解と誤りの増減を数える。速度は送信から表示確定までの中央値と95パーセンタイルを取り、候補を再利用できた場合とできなかった場合を分ける。費用には途中で破棄した入力候補も含め、質問1,000件あたりの総額を[採用する推論先の単価](https://aws.amazon.com/bedrock/pricing/)と [Decisions の単価](https://developers.openai.com/api/docs/guides/decisions)で計算する。

## 検証方法

通常起動と CI の外部モデル呼び出しは0回。合成入力を使い、固定応答でも実接続でも同じローカル HTTP 経路と会話画面を使う。

```sh
make setup
make verify
node tools/loop/conversation-smoke.mjs
```

[単体テスト](../tests/conversation.test.ts)で時刻の読み取り、応答、引数、呼び出し上限を、[ブラウザテスト](../tools/loop/tests/conversation.e2e.mjs)で経路、合成値、地図操作、古い応答の破棄と失敗時の復旧を確認する。画面記録は `.artifacts/conversation/fixed/` と `.artifacts/conversation/live/` に分ける。

### チーム限定プレビュー

ログイン後は会話地図で最新の実測日を開く。

![会話を閉じた初期表示。富山市 AI カメラ人流データを加工。建物・道路は © OpenStreetMap contributors](images/conversation-minimized.png)

地図右下の「まちの動き」で会話を開く。閉じて開き直すと、会話と地図の条件を引き継いで続けられる。

別の条件で調べ直すには「クリア」を押す。入力、候補、会話履歴が消え、地図は最新の実測日の11時台に戻る。年代や性別の絞り込みと時間帯の集計が解除され、次の質問は総曲輪フェリオと中央通りを選んだ状態から始まる。回答待ちの質問だけを止めるには「取り消し」を押す。

合成データの画面例で、[クリア前の30代・12〜14時台の合計](images/conversation-before-clear.png)と[クリア後の全体・11時台の通過数](images/conversation-cleared.png)を確認できる。

「都市プロファイル」（スマホでは「詳細」）を開くと、選択中の地点と時刻で通行者の内訳を確認できる。合成データを使った[PCの表示例](images/conversation-profile-fixture.png)と[スマホの表示例](images/conversation-profile-mobile.png)を参照。

- 実測では「年代」「性別」を切り替え、延べ通過数、分類率、分類済みの中での構成比を確認できる。開始時刻は地図と連動する。例えば 11:00〜13:00 を選ぶと、11時台と12時台を合計する。表の「普段」は直近4週の同曜日・同時間帯の有効日平均。詳しくは[集計と欠測の扱い](pulse-attributes.md)を参照。
- 予測で確認できるのは全体の延べ通過数。属性の内訳を見るには、実測のある日を選んで「実測」に切り替える。
- 「周辺環境」では半径を250mと500mから選べる。周辺人口や施設の表示には、対応するデータを収録した配信版が必要。半径を変えてもカメラの通過数は変わらない。

- 上部の日付欄か「2025年4月1日の中央通りの13時」で過去の実測日を選ぶ。「最新の実測に戻って」で有効な観測地点のある直近の日を選ぶ。「最新の実測を見せて」「6月13日の予測」など日付だけの明確な切り替えは、対象のデータがあればアプリで完結し、モデル判定を待たない。「今日」「昨日」は日本時間が基準。年を省略した月日は表示中の年を優先する。データ種別も省略し、該当日が未収録なら同じ月日の最新の収録年を使う。
- 「今日の富山駅の予測をグラフで」で発行済みの予測を開く。「条件」からも予測の対象日を選べる。実測と予測の両方がある日は上部で切り替えられる。予測は全体の延べ通過数に限り、過去の再計算を除く。通常地図に合わせて時間ごとに整数に丸め、同じ値で合計や増減率も計算する。実測・予測を明示したときに該当データがなければ地図を維持する。
- 「前週と比較」は表示日の7日前の実測と比べる。[データの取得](../apps/web/src/conversation/snapshot.ts)は選択日と前週の明細を読み、普段との比較時には不足する週の通過数だけを追加で取得し、画面を開いた時点の版と照合する。日次更新後は再読み込みして新版を使う。

- 入力中から OpenAI Decisions に質問と直近2問、確定した地図条件を送る。分析が必要な送信時だけ、候補条件や計算の種類・指定割合も含めて Amazon Bedrock の `jp.amazon.nova-2-lite-v1:0` に渡す。推論先は東京・大阪。回答文と観測明細はリクエストの型から除外する。自由入力自体は送信されるため、個人情報や実測値は入力しない。
- [会話 API](../infra/cdk/conversation-web.ts) は東京の Lambda Web Functions で動く。ブラウザーはチームの Cognito アクセストークンを送る。指定したプレビューの Origin だけを受け付ける。質問、応答、トークンはログに記録しない。[Lambda](../src/conversation/lambda.ts) が各呼び出し前に DynamoDB のカウンターを条件付きで更新する。試験開始から最長24時間、全員で Decisions 1,000回、Bedrock 200回まで。同じ1分間に Decisions が60回、Bedrock が15回に達すると、該当するモデル種別と件数だけを警告ログに残す。中断や失敗も数え、期限切れや該当枠の消化後は HTTP 410 を返す。手動の「条件」は引き続き使える。
- 入力を各回1万トークンと仮定し、[Decisions](https://developers.openai.com/api/docs/guides/decisions) の入力1,000万トークン、[Bedrock](https://aws.amazon.com/bedrock/pricing/) の入力200万・出力32,000トークンで約1.9米ドル。為替を1ドル165円とすると推論分は約320円。リクエスト、転送、ログなどは別途従量課金で、金額連動の自動停止は行わない。

### 会話 API の配備と切り戻し

会話の入力中と送信時は同じ `POST /conversation` を使う。[HTTP サーバー](../src/conversation/web-server.ts)が事前確認の OPTIONS に応答し、[起動時に作る検証器](../src/conversation/web-entry.ts)が署名、発行元、有効期限、クライアント、アクセストークン用途、`toyama-preview/read` を確認する。認証はモデル利用枠の確保より前に行う。Cognito の公開鍵取得に失敗した場合は 503 を返し、セッションを維持する。

初回は [従来のスタック](../infra/cdk/conversation.ts) で試験用テーブルを作る。既存のチーム環境ではこの手順を飛ばす。東京の既存プレビューの出力から `WEB_ORIGIN`、`VITE_COGNITO_POOL_ID`、`VITE_COGNITO_CLIENT_ID` を設定する。承認済みの同一アカウントのシークレット ARN を `OPENAI_SECRET_ARN`、試験の終了時刻を Unix ミリ秒で `TRIAL_END_MS` に設定する。更新時も同じ期限を使う。再配備やテーブルの作り直しで試験を延長しない。

```bash
npm run conversation:lambda
npm --prefix infra/cdk run build
(cd infra/cdk && ./node_modules/.bin/cdk synth --app 'node dist/conversation.js' ToyamaPulseConversation)
(cd infra/cdk && ./node_modules/.bin/cdk deploy --app 'node dist/conversation.js' ToyamaPulseConversation)
```

Web Function は同じアカウントの `ToyamaPulsePreview` から `WebOrigin`、`UserPoolId`、`ClientId` を取得して上記3つの画面・認証用環境変数に設定する。`OPENAI_SECRET_ARN` は既存の会話 Lambda と同じ参照先を使う。`ToyamaPulseConversation` の出力 `CounterTable` と `TrialEndMs` はそのまま使う。既存テーブルは削除しない。

```bash
export AWS_REGION=ap-northeast-1
conversation_output() {
  aws cloudformation describe-stacks --stack-name ToyamaPulseConversation \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text
}
export TRIAL_TABLE=$(conversation_output CounterTable)
export TRIAL_END_MS=$(conversation_output TrialEndMs)
npm run conversation:web
npm --prefix infra/cdk run build
node --test infra/cdk/dist/conversation-web.test.js
(cd infra/cdk && ./node_modules/.bin/cdk synth --app 'node dist/conversation-web.js' ToyamaPulseConversationWeb)
(cd infra/cdk && ./node_modules/.bin/cdk deploy --app cdk.out ToyamaPulseConversationWeb)
```

CDK は専用の非公開 S3 に配備用コードを置く。新スタックの `ConversationOrigin` を `VITE_CONVERSATION_ORIGIN` に設定して[チーム用ビルドと配信](aws-preview.md#合成版の初回投入と共通の画面配備)を行う。`VITE_API_ORIGIN` は従来の分析 API のままにする。切り替え前に許可 Origin の事前確認が 204、別 Origin が 403、未認証 POST が 401 になることと、ログイン後の候補・確定回答を確認する。画面を戻す場合は以前の API Gateway を参照する検証済みの Amplify 成果物を再配信する。

[ApplicationManaged](https://docs.aws.amazon.com/lambda/latest/dg/web-functions-endpoint-access-control.html) の URL には未認証のリクエストも届き、関数の利用料が発生し得る。試験期限はモデル呼び出しだけを止める。Web Function の緊急停止は `ToyamaPulseConversationWeb` のエンドポイントを確認し、[リクエスト上限](https://docs.aws.amazon.com/lambda/latest/dg/web-functions-endpoints.html)を 0 に設定する。旧 API も止めるときは旧会話 Lambda の予約済み同時実行数も 0 にする。再配備で上限が戻るため、再開前に両方の設定を確認する。

```bash
aws lambda-web update-web-function-endpoint --region ap-northeast-1 \
  --function-name "$WEB_FUNCTION_NAME" --endpoint-name "$WEB_ENDPOINT_NAME" \
  --throttle-config rateLimit=0
```

### 合成質問での実接続

[実環境の手順](aws-preview.md#実環境での確認)に従い、対象アカウント、費用、送信内容、回数の承認を先に確認する。[専用スクリプト](../tools/loop/conversation-smoke.mjs)は固定した質問と[合成データ](../tools/loop/conversation-fixture.mjs)を使う。このローカル試験とチーム版の利用枠は別に管理する。

東京用の別プロファイル名を `CONVERSATION_PROFILE`、読み取りを承認された Secrets Manager の完全な ARN を `OPENAI_SECRET_ARN` に設定する。既定プロファイルは拒否する。アカウントとリージョンを照合し、サーバー側のメモリだけでキーを扱う。必要な権限は対象のシークレットの読み取りと対象モデルの呼び出し。既定モデルは `gpt-6-luna` と東京の `amazon.nova-lite-v1:0`。

```sh
node tools/loop/conversation-smoke.mjs --live
```

プロセスごとに Decisions 10回、Bedrock 3回まで。失敗も数え、自動で再試行しない。再起動でカウンターは戻るため、承認枠の残りを照合する。前半2問を記録から再生する `--live --resume-share` は追加で最大4回と1回。前半2問と試算の失敗を再生する `--live --resume-chart` は追加で最大2回と0回。再生分を実接続の成功件数に含めない。費用は [Decisions の料金](https://developers.openai.com/api/docs/guides/decisions) と [Bedrock の料金](https://aws.amazon.com/bedrock/pricing/) で見積もる。回数制限は金額による請求停止機能ではない。

### 2026-12-19 の検証記録

| 使ったデータと判定 | 前週比較 | 増減率 | 通過数の5％分の試食 | 次のグラフ |
| --- | --- | --- | --- | --- |
| 合成データと固定応答 | 100件から120件 | 20％増 | 6個 | 14時台 |
| 収録版と固定応答 | 253件から298件 | 約17.8％増 | 15個 | 14時台 |
| 合成データと実接続 | 定型で表示 | Bedrock が増減率を選び20％増 | 操作不一致で拒否。候補を試算に限定した再試行では HTTP 424 | 失敗を再現し、13時を維持。次の実判定で14時台に復帰 |

初回の実接続で使ったのは入力中と送信時を合わせて Decisions 10回、Bedrock 3回。前週比較とグラフでは Bedrock を呼んでいない。試食の再試行と復帰試験では前の対話を再生した。この合成データの試験では、4問連続の実接続は確認していない。

### 試食数の再テスト

前の2問を再生し、「試食を通過数の5％分用意するなら？」だけを実接続で試した。最初に Nova Lite の HTTP 424 が再現した。ツール名を `comparePlaces` に指定し、単一の列挙値を使っていた引数を文字列と説明に変更したところ、`share` が返った。2点を同時に変更したため、エラーの原因は特定していない。

合成データで中央通りの13時を維持し、通過120件の5％で試食6個と表示した。追加分は失敗を含めて Decisions 4回、Bedrock 2回。4問をすべて実接続で通す試験と、変更後の他の分析操作の実接続は行っていない。

![合成データを使った実接続で、試食の目安6個と計算条件を表示](images/conversation-live-share.png)

### チーム版での4問連続試験

2026-12-20（日本時間）、一時利用者でログインし、収録版の中央通りを対象に以下を同じ会話で実行した。各問で入力中と送信時に Decisions を呼び、再生は使っていない。

| 質問 | 画面の結果 | 送信操作から API 応答まで |
| --- | --- | ---: |
| 中央通りの13時を前週と比較 | 前週より45件多い | 0.53秒 |
| 何％増えた？ | Nova 2 Lite が増減率を選び、約17.8％増 | 3.40秒 |
| 試食を通過数の5％分用意するなら？ | Nova 2 Lite が試算を選び、15個 | 0.85秒 |
| 14時のグラフを見せて | 14時台のグラフに復帰 | 0.47秒 |

単発の実測で、描画時間は含めていない。試験中に分析 API の初期読込で HTTP 503 が発生したため、取得を最大3件ずつに分け、認証済みの読み取りに限って503時に1回再試行するよう変更した。更新後に通常地図との切り替え、モバイル幅の表示、ログアウトを確認し、一時利用者は削除した。事前試験を含めたカウンターは Decisions 10回、Bedrock 2回だった。

### 最新の実測・過去の実測・予測の切り替え試験

2026-12-20（日本時間）、チーム版で初期表示が最新の実測日であること、2025年4月1日への日付変更、6月13日の前週比と増減率を確認した。当日分の予測だけがある日は市電の発車予定が収録されておらず、初回に取得エラーが発生した。通常地図と同様に実測日のみ取得するよう変更した。

「今日の富山駅の13時の予測をグラフで」で地図と回答を発行値と照合した。「最新の実測を見せて」でモデルが不要な確認を返したため、明確な日付の切り替えをアプリで処理するよう変更した。再配信後に同じ地点・時刻のまま最新の実測へ戻ること、390px幅での表示、通常地図への切り替え、ログアウトを確認した。試験用の一時利用者は各回で削除した。

![合成データで実測日から予測日に切り替え、日付欄、地図、回答で同じ条件を表示](images/conversation-forecast.png)
