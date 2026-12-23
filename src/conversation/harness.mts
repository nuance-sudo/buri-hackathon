import { createHarness } from "@strands-agents/harness";
import { configureLogging, Model, ModelContentBlockDeltaEvent, ModelContentBlockStartEvent, ModelContentBlockStopEvent,
  ModelMessageStartEvent, ModelMessageStopEvent, tool, type Message, type ModelStreamEvent,
  type StreamOptions } from "@strands-agents/sdk";
import { fromIni } from "@aws-sdk/credential-provider-ini";
import { BedrockModel } from "@strands-agents/sdk/models/bedrock";
import { z } from "zod";
import { analysisKind, analysisReads, focus, maxAnalysisReads, supportsCause, verifyAnalysis, type AnalysisPlan, type ReadName, type Sample } from "./analysis.js";
import type { Turn } from "./contract.js";

export { maxAnalysisReads };
export const ergoId = "global.amazon.ergo-1.0";
export function trialModel(profile: string, modelId: string) {
  if (!profile || profile === "default" || ![ergoId, "amazon.nova-lite-v1:0", "amazon.nova-micro-v1:0"].includes(modelId))
    throw Error("Invalid analysis trial");
  return new BedrockModel({ modelId, maxTokens: 512,
    clientConfig: { credentials: fromIni({ profile }), region: "ap-northeast-1", maxAttempts: 1, ignoreConfiguredEndpointUrls: true } });
}

// Public requests use the Web Function role and the existing Japan-only
// Converse permission. No credentials, profile or model are supplied by a turn.
export function domesticModel() {
  // SDK errors may contain tool inputs. Only the handler emits a sanitized trace.
  configureLogging({ debug() {}, info() {}, warn() {}, error() {} });
  return new BedrockModel({ modelId: "jp.amazon.nova-2-lite-v1:0", stream: false,
    maxTokens: 512, temperature: 0,
    clientConfig: { region: "ap-northeast-1", maxAttempts: 1, ignoreConfiguredEndpointUrls: true } });
}

const description = {
  week: "指定条件と前週同条件の実測通過数と差。null は欠測。",
  usual: "過去4週の同曜日・同条件の有効日数と平均通過数。",
  hourly: "指定地点・時間内で欠測を除いた1時間の実測通過数を降順で比較。同数を含む。",
  surroundings: "同じ時刻の降水量と前週値、近くの催し、最寄り電停の発車予定。乗降実績ではない。",
};

// A fixed model supplies only stream events. The same Strands loop, tool
// validation, limits and result checks run in CI and in an approved trial.
export async function* fixedStream(names: ReadName[], answer: string): AsyncGenerator<ModelStreamEvent> {
  yield new ModelMessageStartEvent({ type: "modelMessageStartEvent", role: "assistant" });
  for (const [i, name] of names.entries()) {
    yield new ModelContentBlockStartEvent({ type: "modelContentBlockStartEvent",
      start: { type: "toolUseStart", name, toolUseId: "read" + i } });
    yield new ModelContentBlockDeltaEvent({ type: "modelContentBlockDeltaEvent", delta: { type: "toolUseInputDelta", input: "{}" } });
    yield new ModelContentBlockStopEvent({ type: "modelContentBlockStopEvent" });
  }
  if (!names.length) {
    yield new ModelContentBlockDeltaEvent({ type: "modelContentBlockDeltaEvent", delta: { type: "textDelta", text: answer } });
    yield new ModelContentBlockStopEvent({ type: "modelContentBlockStopEvent" });
  }
  yield new ModelMessageStopEvent({ type: "modelMessageStopEvent", stopReason: names.length ? "toolUse" : "endTurn" });
}

export interface Trial {
  model: Pick<Model, "stream" | "getConfig">;
  reserve: () => Promise<void>;
}

export async function runAnalysis(t: Turn, data: Sample, signal: AbortSignal, onCall: () => void,
  trial?: Trial, reserveAgentRun?: () => Promise<void>) {
  signal.throwIfAborted();
  const functions = analysisReads(t, data);
  const best = analysisKind(t) === "best";
  const allowed: ReadName[] = best ? ["hourly", "week", "usual"] : ["week", "usual", "surroundings"];
  const reads: ReadName[] = [];
  let calls = 0, requested = 0;
  class BoundedModel extends Model {
    updateConfig() { throw Error("Fixed configuration"); }
    getConfig() { return trial?.model.getConfig() ?? { modelId: "fixed" }; }
    async *stream(messages: Message[], options?: StreamOptions) {
      signal.throwIfAborted();
      if (++calls > 3 || requested !== reads.length) throw Error("Invalid analysis step");
      if (trial) await trial.reserve();
      signal.throwIfAborted();
      onCall();
      const events = trial ? trial.model.stream(messages, options)
        : fixedStream(calls === 1 ? allowed : [], best ? "hourly" : "unknown");
      for await (const event of events) {
        signal.throwIfAborted();
        if (event.type === "modelContentBlockStartEvent" && event.start?.type === "toolUseStart" &&
            (++requested > maxAnalysisReads || !allowed.some(name => name === event.start?.name)))
          throw Error("Invalid analysis tool");
        yield event;
      }
    }
  }
  const agent = await createHarness({
    model: new BoundedModel(), printer: false, retryStrategy: null,
    builtinTools: [], builtinPlugins: [], skills: false, session: false, memory: false,
    backgroundTasks: false, contextManager: false, caching: false,
    tools: allowed.map(name => tool({
      name, description: description[name], inputSchema: z.strictObject({}),
      callback: () => {
        signal.throwIfAborted();
        if (reads.length >= maxAnalysisReads) throw Error("Analysis read limit");
        reads.push(name);
        return functions[name]();
      },
    })),
    systemPrompt: best
      ? "出店・下見の候補を hourly で調べます。必要に応じて候補と同じ地点・時間の前週は week、過去4週の同曜日は usual で確認できます。最終出力は hourly の1語のみ。"
      : "通過数の増減を調べます。week で前週と比較し、必要に応じて usual や surroundings で掘り下げます。" +
        "原因は断定できません。追加確認すべき要因を1語で返してください。近隣の催しがあれば festival、" +
        "降水量に差があれば rain、根拠がない場合や通過数に差がない場合は unknown。説明文や数値は禁止。",
  });
  signal.throwIfAborted();
  await reserveAgentRun?.();
  signal.throwIfAborted();
  const result = await agent.invoke(JSON.stringify({ text: t.text, history: t.history.slice(-3), conditions: t.candidate }),
    { cancelSignal: signal, limits: { turns: 3, outputTokens: 1536, totalTokens: 16000 } });
  signal.throwIfAborted();
  if (result.stopReason !== "endTurn" || requested !== reads.length) throw Error("Incomplete analysis");
  const plan: AnalysisPlan = { version: data.version, reads, focus: focus.parse(result.toString().trim()) };
  // A proposed cause is optional. Keep a verified comparison if Nova names a
  // cause contradicted by the readings. Never relax the required tool checks.
  if (!best && trial?.model.getConfig().modelId === "jp.amazon.nova-2-lite-v1:0" &&
      !supportsCause(data, plan, functions)) {
    plan.focus = "unknown";
  }
  verifyAnalysis(t, data, plan);
  return plan;
}
