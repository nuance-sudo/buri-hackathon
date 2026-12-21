import { expect, it, vi } from "vitest";
import type { ConverseCommandOutput, ToolUseBlock } from "@aws-sdk/client-bedrock-runtime";
import { selection, type Turn } from "../src/conversation/contract.js";
import { limitCalls, parseResolution, resolveRequest } from "../src/conversation/models.js";
import { CallLimit } from "../src/conversation/router.js";

const base = selection.parse({ places: ["09"], date: "2026-06-13", hour: 13, from: 5, to: 23,
  age: 3, metric: "hour", view: "when", area: null, all: false, zoom: 0 });
const request: Turn = {
  version: 2, phase: "submit", need: "clarify", text: "夕方は？", history: ["マルート前の通過数"],
  base, candidate: base, purpose: "read.value", options: ["h17", "h18", "unavailable"], hint: "time",
};

type Output = Pick<ConverseCommandOutput, "stopReason" | "output">;
function reply(input: ToolUseBlock["input"], name = "resolve"): Output {
  return { stopReason: "tool_use", output: { message: { role: "assistant", content: [{ toolUse: {
    name, input, toolUseId: "1",
  } }] } } };
}

it("provides only the text, validated selection and permitted choices to a single forced tool", () => {
  const req = resolveRequest(request, "test-model");
  expect(req.modelId).toBe("test-model");
  expect(req.system?.[0].text).toContain("h17: 17時台");
  expect(req.system?.[0].text).toContain("unavailable: データの範囲外");
  expect(JSON.parse(req.messages![0].content![0].text!)).toEqual({
    text: request.text, history: request.history, base, candidate: base,
    purpose: request.purpose, need: request.need, hint: request.hint, options: request.options,
  });
  expect(req.toolConfig?.toolChoice).toEqual({ tool: { name: "resolve" } });
  expect(req.toolConfig?.tools).toHaveLength(1);
  expect(req.toolConfig?.tools?.[0].toolSpec?.inputSchema?.json).toEqual({
    type: "object", additionalProperties: false, required: ["action"],
    properties: { action: { type: "string", enum: request.options } },
  });
});

it("describes candidate execution and default time ranges using the agreed meanings", () => {
  const candidate: Turn = { ...request, need: "direct", hint: "candidate", options: ["candidate", "unavailable"] };
  const req = resolveRequest(candidate, "test-model");
  expect(req.system?.[0].text).toContain("candidate: 画面が解釈した候補条件で元の操作を実行する");
  expect(parseResolution(reply({ action: "candidate" }), candidate)).toBe("candidate");
  const times = resolveRequest({ ...request, options: ["morning", "noon", "evening", "night", "unavailable"] }, "test-model");
  for (const range of ["6〜9時台", "11〜13時台", "16〜18時台", "19〜22時台"]) {
    expect(times.system?.[0].text).toContain(range);
  }
});

it("rejects absent, empty, duplicate and invalid option lists", () => {
  for (const options of [undefined, [], ["unavailable"], ["h17", "h17", "unavailable"], ["h24", "unavailable"], ["unknown", "unavailable"], ["h17", "h18"]]) {
    expect(() => resolveRequest({ ...request, options }, "test-model")).toThrow();
  }
});

it("accepts a single offered action and rejects extra fields or unoffered choices", () => {
  expect(parseResolution(reply({ action: "h17" }), request)).toBe("h17");
  expect(parseResolution(reply({ action: "unavailable" }), request)).toBe("unavailable");
  const malformed: ToolUseBlock["input"][] = [
    {}, { action: "h19" }, { action: 17 }, { action: "h17", value: 123 }, { action: "h17", name: "resolve" },
  ];
  for (const input of malformed) {
    expect(() => parseResolution(reply(input), request)).toThrow();
  }
  expect(() => parseResolution(reply({ action: "h17" }, "review"), request)).toThrow();
  expect(() => parseResolution({ ...reply({ action: "h17" }), stopReason: "end_turn" }, request)).toThrow();
  const content = [reply({ action: "h17" }).output!.message!.content![0], reply({ action: "h18" }).output!.message!.content![0]];
  expect(() => parseResolution({ stopReason: "tool_use", output: { message: { role: "assistant", content } } }, request)).toThrow();
});

it("charges resolution to the shared Bedrock budget, including failed attempts", async () => {
  const resolve = vi.fn(async () => { throw new Error("failure"); });
  const review = vi.fn(async () => ({ purpose: "read.value" }));
  const analyze = vi.fn(async () => ({ name: "timeSeries", operation: "series" }));
  const decide = vi.fn(async () => ({ view: "when", time: "inherit", aggregation: "unspecified" }));
  const models = limitCalls({ resolve, review, analyze, decide }, 1, 2);
  const signal = new AbortController().signal;
  await expect(models.resolve!(request, signal)).rejects.toThrow("failure");
  await expect(models.review!(request, signal, ["purpose"])).resolves.toEqual({ purpose: "read.value" });
  await expect(models.analyze(request, signal)).rejects.toBeInstanceOf(CallLimit);
  await expect(models.resolve!(request, signal)).rejects.toBeInstanceOf(CallLimit);
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(review).toHaveBeenCalledTimes(1);
  expect(analyze).not.toHaveBeenCalled();
  await expect(models.decide(request, signal)).resolves.toMatchObject({ view: "when" });
  expect(decide).toHaveBeenCalledTimes(1);
});

it("does not reserve a Bedrock call for an aborted request", async () => {
  const resolve = vi.fn(async () => "h17");
  const models = limitCalls({ resolve, decide: vi.fn(), analyze: vi.fn() }, 1, 1);
  await expect(models.resolve!(request, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  await expect(models.resolve!(request, new AbortController().signal)).resolves.toBe("h17");
  expect(resolve).toHaveBeenCalledTimes(1);
});

it("can resolve without requesting the Decisions secret", async () => {
  const { SecretsManagerClient } = await import("@aws-sdk/client-secrets-manager");
  const { BedrockRuntimeClient } = await import("@aws-sdk/client-bedrock-runtime");
  const { createModels } = await import("../src/conversation/models.js");
  const secret = vi.spyOn(SecretsManagerClient.prototype, "send").mockRejectedValue(new Error("No secret"));
  const send = vi.spyOn(BedrockRuntimeClient.prototype, "send").mockResolvedValue(reply({ action: "h17" }) as never);
  try {
    const models = await createModels({ region: "ap-northeast-1", maxAttempts: 1, ignoreConfiguredEndpointUrls: true },
      "test", "test-model");
    await expect(models.resolve!(request, new AbortController().signal)).resolves.toBe("h17");
    expect(secret).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
  } finally {
    send.mockRestore();
    secret.mockRestore();
  }
});
