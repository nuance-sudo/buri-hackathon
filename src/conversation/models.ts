import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import type { ConverseCommandInput, ConverseCommandOutput } from "@aws-sdk/client-bedrock-runtime";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { fromIni } from "@aws-sdk/credential-provider-ini";
import { intent } from "./interpret.js";
import { expectedTool, operations, toolCall } from "./contract.js";
import type { Decision, Purpose, Turn } from "./contract.js";
import { CallLimit, type Models } from "./router.js";
import { decisionAnswers, choices, type Field } from "./review.js";

const labels: Record<Decision, string> = {
  find: "観測地点を探す", compare: "同じ時間帯の地点比較、またはareaIdsで指定されたエリアごとの通過数合計",
  when: "日付や時刻の選択", filter: "年代または性別の絞り込み", chart: "時系列のグラフ・ピーク",
  rank: "地点の多い順", weather: "気象", event: "催事または前週との件数差",
  usual: "普段との比較・直前4回の同曜日の平均（時間平均とは別）",
  tram: "最寄りの電停・発車予定", map: "地図の拡大縮小",
  analysis: "時刻間の差・増減率・試算・最少・提案・解釈", clarify: "条件が曖昧または収録外",
};

const purposes: Record<Purpose, string> = {
  "read.value": "時点・区間の値、合計、平均。場所や日付など条件だけの選択も含む",
  "read.series": "時刻ごとの内訳・推移",
  "compare.difference": "地点・時刻・日付の間で値を比較する。差や増減を元の単位で知りたい",
  "compare.rate": "実際の変化の割合を、基準の値から計算したい",
  "rank.order": "順位、最多・最少の場所や時間、最適な候補",
  "derive.proportion": "仮定した割合や頻度を掛けた見込みや必要数。増減率とは別",
  "explain.result": "根拠、解釈、提案が必要",
  clarify: "何を知りたいか判断できない。条件が足りなくても目的が分かればその目的を選ぶ",
};

export function decisionRequest(t: Turn) {
  const { text, history, base } = t;
  return {
    model: "gpt-6-luna",
    input: JSON.stringify({ history, base, text }),
    questions: [t.version === 2 ? {
      type: "choice", name: "purpose",
      instructions: "富山市の通行量地図。確定条件と履歴から省略を補い、最後の text で求める結果を選ぶ。表示形式とは分ける。明示された新しい条件が優先。",
      choices: Object.entries(purposes).map(([value, description]) => ({ value, description })),
    } : {
      type: "choice", name: "view",
      instructions: "富山市の通行量地図。履歴と確定条件を踏まえ、最後の text に最適な表示を選ぶ。入力中は途中までの意図を使う。",
      choices: Object.entries(labels).map(([value, description]) => ({ value, description })),
    }, {
      type: "choice", name: "time",
      instructions: "text に今回指定された時刻の関係。日付、年代、順位、出店の長さ（1時間だけ等）は時刻に含めない。",
      choices: [
        { value: "inherit", description: "時刻の変更なし" },
        { value: "hour", description: "1つの時刻・相対移動" },
        { value: "range", description: "開始から終了まで連続する期間" },
        { value: "pair", description: "離れた2時刻を比較" },
        { value: "ask", description: "時刻が曖昧" },
      ],
    }, {
      type: "choice", name: "aggregation",
      instructions: "今回の文中で指定された集計方法。前の質問から補わない。",
      choices: [
        { value: "unspecified", description: "指定なし" },
        { value: "sum", description: "延べ合計" },
        { value: "mean", description: "1時間あたりの平均" },
        { value: "peak", description: "最多の時間帯" },
        { value: "hour", description: "時間ごとの値" },
      ],
    }],
  };
}

export function parseDecision(body: unknown, version?: 2) {
  const answers = (body as {answers?: {type: string; name: string; choice: unknown; confidence?: unknown}[]})?.answers;
  if (!Array.isArray(answers) || answers.length !== 3 || answers.some(a => a?.type !== "choice" || typeof a.name !== "string") ||
      new Set(answers.map(a => a.name)).size !== 3) {
    throw new Error("Decision unavailable");
  }
  if (version === 2) {
    return decisionAnswers.parse(Object.fromEntries(answers.map(a => [a.name, {
      choice: a.choice, confidence: a.confidence,
    }])));
  }
  return intent.parse(Object.fromEntries(answers.map(a => [a.name, a.choice])));
}

// Review a closed set of labels, never an operation, row, number or coordinate.
// Reuse the same choice definitions as the first pass.
export function reviewRequest(t: Turn, modelId: string, fields: readonly Field[]): ConverseCommandInput {
  const questions = decisionRequest(t).questions.filter(q => fields.some(k => k === q.name));
  return {
    modelId,
    system: [{ text: "指定された設問だけを再判定し、各設問の value を一つ選ぶ。最後の発言の明示条件を優先する。回答文や操作は生成しない。判断できないときは目的は clarify、時刻は ask、集計は unspecified。" }],
    messages: [{ role: "user", content: [{ text: JSON.stringify({ text: t.text, history: t.history, base: t.base, questions }) }] }],
    inferenceConfig: { maxTokens: 160, temperature: 0 },
    toolConfig: {
      toolChoice: { tool: { name: "review" } },
      tools: [{ toolSpec: {
        name: "review", description: "再判定した設問だけを返す",
        inputSchema: { json: {
          type: "object", additionalProperties: false, required: [...fields],
          properties: Object.fromEntries(fields.map(k => [k, { type: "string", enum: choices.shape[k].options }])),
        } },
      } }],
    },
  };
}

const descriptions = {
  comparePlaces: "地点別の比較。minimum 最少、rate 前週比、share 割合の試算、compare その他の比較",
  timeSeries: "時間帯別。hours 時刻間の差、best 1時間の出店候補、series 推移・ピークの解説",
  transitAccess: "access 最寄り電停への直線距離と予定本数",
};

export function agentRequest(t: Turn, modelId: string): ConverseCommandInput {
  // For a fully specified calculation, expose only the compatible operation.
  // Keep the broader tool catalog for open-ended advice and interpretation.
  const required = ["rate", "share", "hours", "best", "minimum"].includes(t.need) ? expectedTool(t) : undefined;
  function operationSchema(ops: readonly string[]): Record<string, string | string[]> {
    if (required) return { type: "string", description: 'Use the exact operation "' + required.operation + '".' };
    return { type: "string", enum: [...ops] };
  }
  const allowed = required ? [[required.name, [required.operation]] as const] : Object.entries(operations);
  return {
    modelId,
    system: [{ text: "最後の質問 text に対し、確定条件 base と解析済み条件 candidate を使って読み取り専用ツールを1回選ぶ。計算と回答文の作成はツールが行う。条件を書き換えない。" }],
    messages: [{ role: "user", content: [{ text: JSON.stringify(t) }] }],
    inferenceConfig: { maxTokens: 160, temperature: 0 },
    toolConfig: {
      toolChoice: required ? { tool: { name: required.name } } : { any: {} },
      tools: allowed.map(([name, ops]) => ({ toolSpec: {
        name, description: required ? "条件を変えずに " + required.operation + " を実行する。operation は " + required.operation + " のみ。"
          : descriptions[name as keyof typeof descriptions],
        inputSchema: { json: { type: "object", required: ["operation"], additionalProperties: false,
          properties: { operation: operationSchema(ops) } } },
      } })),
    },
  };
}

function readCall(output: Pick<ConverseCommandOutput, "stopReason" | "output">) {
  const uses = output.output?.message?.content?.filter(block => block.toolUse);
  const call = uses?.[0]?.toolUse;
  if (output.stopReason !== "tool_use" || uses?.length !== 1 || !call?.input ||
      typeof call.input !== "object" || Array.isArray(call.input) || "name" in call.input) {
    throw new Error("No unique tool call");
  }
  return { name: call.name, input: call.input };
}

export function parseAgent(output: Pick<ConverseCommandOutput, "stopReason" | "output">) {
  const call = readCall(output);
  return toolCall.parse({ name: call.name, ...call.input });
}

export function parseReviewCall(output: Pick<ConverseCommandOutput, "stopReason" | "output">) {
  const call = readCall(output);
  if (call.name !== "review") throw new Error("Unexpected review tool");
  return call.input;
}

// Charge attempts, including failed requests. No retries, no cross-region inference profiles.
export function limitCalls(models: Models, decisionLimit = 10, agentLimit = 3): Models {
  if (![decisionLimit, agentLimit].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error("Invalid limits");
  function reserveAgent(signal: AbortSignal) {
    signal.throwIfAborted();
    if (agentLimit-- <= 0) throw new CallLimit("Agent limit");
  }
  return {
    async decide(t, signal) {
      signal.throwIfAborted();
      if (decisionLimit-- <= 0) throw new CallLimit("Decision limit");
      return models.decide(t, signal);
    },
    review: models.review && (async (t, signal, fields) => {
      reserveAgent(signal);
      return models.review!(t, signal, fields);
    }),
    async analyze(t, signal) {
      reserveAgent(signal);
      return models.analyze(t, signal);
    },
  };
}

export async function liveModels(profile: string, arn: string, modelId: string,
  limits?: { decisionLimit: number; agentLimit: number }): Promise<Models> {
  const account = /^arn:aws:secretsmanager:ap-northeast-1:(\d{12}):secret:[\w/+=.@-]+$/.exec(arn)?.[1];
  if (!account || !profile || profile === "default" || !/^amazon\.nova-(micro|lite)-v1:0$/.test(modelId)) {
    throw new Error("Specify a dedicated profile, Tokyo secret ARN and local Nova model");
  }
  const region = "ap-northeast-1";
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 1, ignoreConfiguredEndpointUrls: true };
  const identity = await new STSClient(config).send(new GetCallerIdentityCommand({}));
  if (identity.Account !== account || account === "000000000000") throw new Error("Wrong account");
  return limitCalls(await createModels(config, arn, modelId), limits?.decisionLimit, limits?.agentLimit);
}

export async function createModels(
  config: { region: string; maxAttempts: number; ignoreConfiguredEndpointUrls: boolean; credentials?: ReturnType<typeof fromIni> },
  arn: string, modelId: string, signal?: AbortSignal,
): Promise<Models> {
  const secret = await new SecretsManagerClient(config).send(new GetSecretValueCommand({ SecretId: arn }), { abortSignal: signal });
  const raw = secret.SecretString?.trim() ?? "";
  const key = raw.startsWith("{") ? JSON.parse(raw).OPENAI_API_KEY : raw;
  if (typeof key !== "string" || !/^[!-~]+$/.test(key)) throw new Error("Invalid key format");
  const runtime = new BedrockRuntimeClient(config);
  return {
    async decide(t, signal) {
      const res = await fetch("https://api.openai.com/v1/decisions", {
        method: "POST", redirect: "error", signal,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: JSON.stringify(decisionRequest(t)),
      });
      if (!res.ok) throw new Error("Decision HTTP " + res.status);
      return parseDecision(await res.json(), t.version);
    },
    async review(t, signal, fields) {
      const command = new ConverseCommand(reviewRequest(t, modelId, fields));
      return parseReviewCall(await runtime.send(command, { abortSignal: signal }));
    },
    async analyze(t, signal) {
      return parseAgent(await runtime.send(new ConverseCommand(agentRequest(t, modelId)), { abortSignal: signal }));
    },
  };
}
