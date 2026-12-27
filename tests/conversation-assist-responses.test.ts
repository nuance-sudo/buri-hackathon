import { afterEach, expect, it, vi } from "vitest";
import { assistAnalysis, type AnalysisContext } from "../src/conversation/assist-analysis.js";
import { generateAnalysis } from "../src/conversation/assist-responses.js";

const input = { text: "この2か所の差が一番小さかったのは昨日の何時台？", current: "compare", multiple: false };
const plan = { operation: "min_gap", text: "同じ時間帯の通過数を比べ、差の小さい順に並べます。", view: "bars", threshold: null };
const part = { type: "output_text", text: JSON.stringify(plan) };
const message = { type: "message", status: "completed", role: "assistant", content: [part] };
const result = { status: "completed", output: [message] };
const run = (signal = new AbortController().signal) => generateAnalysis(input,"test-key",signal);

afterEach(() => { vi.unstubAllGlobals(); });

it("requests only a structured analysis with the original input, without measurements or tools", async () => {
  const signal = new AbortController().signal;
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json(result));
  vi.stubGlobal("fetch",send);
  const extended = { ...input, history:["secret"], observations:[24678] };
  await expect(generateAnalysis(extended,"test-key",signal)).resolves.toEqual(plan);
  expect(send).toHaveBeenCalledOnce();
  const [url,init] = send.mock.calls[0];
  expect(url).toBe("https://api.openai.com/v1/responses");
  expect(init).toMatchObject({method:"POST",redirect:"error",headers:{Authorization:"Bearer test-key"}});
  expect(init?.signal).toBe(signal);
  const body = JSON.parse(String(init?.body));
  expect(JSON.parse(body.input)).toEqual(input);
  expect(body).not.toHaveProperty("tools");
  expect(init?.body).not.toContain("test-key");
  expect(init?.body).not.toContain("24678");
  expect(body).toMatchObject({
    model:"gpt-6-luna",store:false,max_output_tokens:384,reasoning:{effort:"none"},
    text:{format:{type:"json_schema",strict:true,schema:{
      type:"object",additionalProperties:false,required:["operation","text","view","threshold"],
      properties:{operation:{enum:assistAnalysis.shape.operation.options},view:{enum:["bars","table"]}},
    }}},
  });
});

it("accepts an above-threshold plan after a reasoning item and keeps the original text isolated", async () => {
  const above = {operation:"above",text:"指定された件数を超える地点を一覧で示します。",view:"table",threshold:1000};
  const answer = {...message,content:[{...part,text:JSON.stringify(above)}]};
  vi.stubGlobal("fetch",vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    ...result, output:[{type:"reasoning",summary:[]},answer],
  })));
  await expect(generateAnalysis({...input,text:"富山駅周辺で千件を超えた地点を挙げて"},"key",new AbortController().signal))
    .resolves.toEqual(above);
});

it("requires one completed message and never uses refused, conflicting or malformed output", async () => {
  const send = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch",send);
  const refusal = {type:"refusal",refusal:"private"};
  for (const response of [
    {...result,status:"incomplete"}, {...result,incomplete_details:{reason:"max_output_tokens"}},
    {...result,error:{message:"private"}}, {...result,output_text:part.text,output:[]},
    { ...result,output:[message,message] }, { ...result,output:[{type:"function_call"},message] },
    ...[{status:"incomplete"},{role:"user"},{content:[refusal]},{content:[part,refusal]},
      {content:[{...part,text:"private"}]}, {content:[{...part,text:" ".repeat(2100)+part.text}]},
      {content:[{...part,text:JSON.stringify({...plan,command:"private"})}]}]
      .map(patch=>({...result,output:[{...message,...patch}]})),
  ]) {
    send.mockResolvedValueOnce(Response.json(response));
    await expect(run()).rejects.toThrow(/^Invalid analysis response$/);
  }
});

it("rejects untrusted fields, figures and links on both sides of the wire", () => {
  for (const patch of [
    {operation:"sql"},{view:"iframe"},{threshold:1},{operation:"above"},{operation:"above",threshold:-1},
    {operation:"above",threshold:1.5},{operation:"above",threshold:"1000"},{operation:"low",sites:["09"]},
    ...["", "あ".repeat(121),"最小は１２人です。","通過数は千件です。","認証\nコード","リンク https://example.com",
      "＜script＞","地図を変更\u202e"].map(text=>({text})),
  ]) expect(assistAnalysis.safeParse({...plan,...patch}).success).toBe(false);
  for (const operation of ["clarify","unsupported"])
    expect(assistAnalysis.safeParse({...plan,operation,text:"どの時間帯を比べますか？"}).success).toBe(true);
});

it("does not retry a provider failure or include its response in the error", async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response("private",{status:429}));
  vi.stubGlobal("fetch",send);
  await expect(run()).rejects.toThrow(/^Responses HTTP 429$/);
  expect(send).toHaveBeenCalledOnce();
});

it("does not expose transport error details", async () => {
  vi.stubGlobal("fetch",vi.fn<typeof fetch>().mockRejectedValue(new Error("private")));
  await expect(run()).rejects.toThrow(/^Responses request failed$/);
});

it("skips sensitive or cancelled requests and discards a response received after cancellation", async () => {
  const ctrl = new AbortController();
  const send = vi.fn<typeof fetch>().mockImplementation(async () => {
    ctrl.abort();
    return Response.json(result);
  });
  vi.stubGlobal("fetch",send);
  await expect(run(AbortSignal.abort())).rejects.toMatchObject({name:"AbortError"});
  await expect(generateAnalysis({...input,text:"test@example.com"},"key",ctrl.signal)).rejects.toThrow("Sensitive input");
  expect(send).not.toHaveBeenCalled();
  await expect(run(ctrl.signal)).rejects.toMatchObject({name:"AbortError"});
  expect(send).toHaveBeenCalledOnce();
});

it("requests a single read-only function for contextual C and rejects arbitrary or duplicate calls",async()=>{
  const context: AnalysisContext = {selection:{places:["マルート前","マリエ富山"],dates:["2026-12-26"],from:5,to:23,attribute:"全体"}};
  const call = {type:"function_call",name:"read_passages",arguments:JSON.stringify(plan)};
  const send = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch",send);
  function request(...output:unknown[]) {
    send.mockResolvedValueOnce(Response.json({status:"completed",output}));
    return generateAnalysis({...input,context},"test-key",new AbortController().signal);
  }
  await expect(request(call)).resolves.toEqual(plan);
  const body = JSON.parse(String(send.mock.calls[0][1]?.body));
  expect(JSON.parse(body.input).context).toEqual(context);
  expect(body).toMatchObject({parallel_tool_calls:false,store:false,tools:[{name:"read_passages",strict:true}]});
  await expect(request(call,call)).rejects.toThrow();
  await expect(request({...call,name:"write"})).rejects.toThrow();
  await expect(request(message)).rejects.toThrow();
});
