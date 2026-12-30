import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DynamoDBClient, TransactWriteItemsCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { handler } from "../src/conversation/lambda.js";
import { parseLayoutReply } from "../src/conversation/assist-b.js";
import { EVENT_START_MS } from "../src/api/event-access.js";

const input = { text:"この2か所の差が一番小さかったのは昨日の何時台？",current:"compare",multiple:false } as const;
const body = {assistB:true,phase:"submit",...input,answerability:true,responses:"include_clarify"} as const;
const origin = "https://preview.example.org";
const member = {
  routeKey:"POST /conversation", headers:{ origin,"content-type":"application/json" },
  requestContext:{authorizer:{jwt:{claims:{token_use:"access",client_id:"client",sub:"alice"},scopes:["toyama-preview/read"]}}},
  body:JSON.stringify(body),
};
const layout = { card:"compare",readiness:"ready",showLocation:"hide",showCalendar:"hide",
  showTime:"hide",showAge:"hide",showGender:"hide",multiDay:"no",answerability:"reasoning" };
const plan = { operation:"min_gap",text:"同じ時間帯の通過数の差を比べます。",view:"bars",threshold:null };
const send = vi.fn<typeof fetch>();
function decisions(changes:object = {}) {
  send.mockResolvedValueOnce(Response.json({answers:Object.entries({...layout,...changes})
    .map(([name,choice])=>({name,type:"choice",choice}))}));
}

beforeEach(()=>{
  vi.spyOn(Date,"now").mockReturnValue(EVENT_START_MS - 60_000);
  vi.stubEnv("CLIENT_ID","client").stubEnv("WEB_ORIGIN",origin).stubEnv("PUBLIC_EVENT","burikaigi2027")
    .stubEnv("TRIAL_TABLE","daily-table").stubEnv("EVENT_TRIAL_TABLE","event-table")
    .stubEnv("ASSIST_RESPONSES_ENABLED","true")
    .stubEnv("SECRET_ARN","fixture").stubEnv("ASSIST_RESPONSES_MODEL","gpt-6-luna");
  vi.spyOn(DynamoDBClient.prototype,"send").mockImplementation(async()=>({}));
  vi.spyOn(SecretsManagerClient.prototype,"send").mockImplementation(async()=>({SecretString:"test-only"}));
  vi.stubGlobal("fetch",send);
});
afterEach(()=>{ send.mockReset(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const inquiry = { eventInquiry:true, phase:"submit", text:"昨日の総曲輪、何かあった？" };
const eventRequest = { ...member, body:JSON.stringify(inquiry) };

it.each(["search","why","clarify"])("selects %s with just one event question and no generation", async intent => {
  send.mockResolvedValueOnce(Response.json({answers:[{type:"choice",name:"intent",choice:intent}]}));
  expect(await handler(eventRequest)).toMatchObject({statusCode:200,body:JSON.stringify({intent})});
  expect(send).toHaveBeenCalledOnce();
  const [url, init] = send.mock.calls[0];
  expect(url).toBe("https://api.openai.com/v1/decisions");
  const payload = JSON.parse(String(init?.body));
  expect(JSON.parse(payload.input)).toEqual({text:inquiry.text});
  expect(payload.questions).toHaveLength(1);
  expect(payload.questions[0]).toMatchObject({type:"choice",name:"intent"});
  expect(payload.questions[0].choices.map((c:{value:string})=>c.value)).toEqual(["search","why","clarify"]);
  const db = vi.mocked(DynamoDBClient.prototype.send);
  expect(db).toHaveBeenCalledOnce();
  expect(db.mock.calls[0][0]).toMatchObject({input:{TransactItems:[
    {Update:{Key:{provider:{S:expect.stringMatching(/#decisions$/)}}}},
    {Update:{Key:{provider:{S:expect.stringMatching(/#user#/)}}}},
  ]}});
});

it("keeps guest, event-day, private and malformed inquiries out of Decisions", async () => {
  expect((await handler({...eventRequest,requestContext:{}})).statusCode).toBe(401);
  for (const patch of [{phase:"preview"},{history:[]},{questions:[]},{responses:true},{text:"test@example.com"},{text:" ".repeat(20)}])
    expect((await handler({...member,body:JSON.stringify({...inquiry,...patch})})).statusCode).toBe(400);
  vi.spyOn(Date,"now").mockReturnValue(EVENT_START_MS);
  expect((await handler(eventRequest)).statusCode).toBe(403);
  expect((await handler({...eventRequest,routeKey:"POST /event/conversation",requestContext:{}})).statusCode).toBe(403);
  expect(send).not.toHaveBeenCalled();
  expect(DynamoDBClient.prototype.send).not.toHaveBeenCalled();
  expect(SecretsManagerClient.prototype.send).not.toHaveBeenCalled();
});

it("rejects an out-of-contract event choice without generating a fallback or retrying", async () => {
  vi.spyOn(console,"warn").mockImplementation(()=>{});
  send.mockResolvedValueOnce(Response.json({answers:[{type:"choice",name:"intent",choice:"apply"}]}));
  expect(await handler(eventRequest)).toMatchObject({statusCode:503,body:"{}"});
  expect(send).toHaveBeenCalledOnce();
});

it("uses one user slot, one secret read and two independently metered requests for analysis",async()=>{
  decisions();
  send.mockResolvedValueOnce(Response.json({status:"completed",output:[
    {type:"message",status:"completed",role:"assistant",content:[{type:"output_text",text:JSON.stringify(plan)}]},
  ]}));
  const res = await handler(member);
  expect(res.statusCode).toBe(200);
  expect(parseLayoutReply(body,JSON.parse(res.body))).toEqual({...layout,generation:{plan}});
  expect(SecretsManagerClient.prototype.send).toHaveBeenCalledOnce();
  expect(send.mock.calls.map(([url])=>url)).toEqual(["https://api.openai.com/v1/decisions","https://api.openai.com/v1/responses"]);
  for (const [,init] of send.mock.calls) {
    const payload = JSON.parse(String(init?.body));
    expect(payload.model).toBe("gpt-6-luna");
    expect(JSON.parse(payload.input)).toEqual(input);
  }
  const db = vi.mocked(DynamoDBClient.prototype.send);
  expect(db).toHaveBeenCalledTimes(2);
  expect(db.mock.calls[0][0]).toBeInstanceOf(TransactWriteItemsCommand);
  expect(db.mock.calls[1][0]).toBeInstanceOf(UpdateItemCommand);
  expect(db.mock.calls[1][0]).toMatchObject({input:{TableName:"daily-table",
    Key:{provider:{S:expect.stringMatching(/#responses$/)}},ExpressionAttributeValues:{":limit":{N:"100"}}}});
});

it("never generates on direct layouts, disallowed inputs or the old client",async()=>{
  for (const change of [{answerability:"unsupported"},
    {readiness:"partial"},{readiness:"unsupported"}]) {
    decisions(change);
    expect(JSON.parse((await handler(member)).body)).toEqual({...layout,...change});
    expect(()=>parseLayoutReply(body,{...layout,...change,generation:{plan}})).toThrow();
  }
  for (const answerability of ["direct","clarify"]) {
    decisions({answerability});
    const simple = {...body,responses:answerability==="direct" ? body.responses : true as const};
    expect(JSON.parse((await handler({...member,body:JSON.stringify(simple)})).body)).toEqual({...layout,answerability});
    expect(()=>parseLayoutReply(simple,{...layout,answerability,generation:{plan}})).toThrow();
  }
  const old = {...body,responses:undefined};
  decisions();
  expect(JSON.parse((await handler({...member,body:JSON.stringify(old)})).body)).toEqual(layout);
  expect(()=>parseLayoutReply(old,{...layout,generation:{plan}})).toThrow();
  vi.stubEnv("ASSIST_RESPONSES_MODEL",undefined);
  decisions();
  expect(JSON.parse((await handler(member)).body)).toEqual(layout);
  expect(send).toHaveBeenCalledTimes(7);
  expect(DynamoDBClient.prototype.send).toHaveBeenCalledTimes(7);
});

it("rejects guest, missing identity and injected analysis before any call",async()=>{
  for (const patch of [{responses:"yes"},{text:"test@example.com"},{answerability:undefined},{generation:{plan}},{model:"custom"},{observations:[25]}])
    expect((await handler({...member,body:JSON.stringify({...body,...patch})})).statusCode).toBe(400);
  expect((await handler({...member,requestContext:{}})).statusCode).toBe(401);
  vi.spyOn(Date,"now").mockReturnValue(EVENT_START_MS);
  expect((await handler({...member,routeKey:"POST /event/conversation",requestContext:{}})).statusCode).toBe(403);
  expect(send).not.toHaveBeenCalled();
  expect(DynamoDBClient.prototype.send).not.toHaveBeenCalled();
});

it("keeps the routing result when generation fails or its own counter is exhausted",async()=>{
  decisions();
  send.mockResolvedValueOnce(new Response("secret diagnostic",{status:429}));
  expect(JSON.parse((await handler(member)).body)).toEqual({...layout,generation:{error:"unavailable"}});
  decisions();
  vi.mocked(DynamoDBClient.prototype.send).mockResolvedValueOnce({} as never)
    .mockRejectedValueOnce(Object.assign(new Error(),{name:"ConditionalCheckFailedException"}));
  expect(JSON.parse((await handler(member)).body)).toEqual({...layout,generation:{error:"limit"}});
  expect(send).toHaveBeenCalledTimes(3);
});

it("sends every complete clarification to Responses, including ordinary missing filters",async()=>{
  for (const [text,operation] of [[input.text,"min_gap"],["仕事帰りの人が多そうな時間帯","peak"],
    ["若い人ってどれくらい通る？","clarify"]]) {
    const request = {...body,text,current:text===input.text ? "compare" as const : "none" as const};
    decisions({answerability:"clarify",readiness:"select",showTime:"ask"});
    const analysis = {...plan,operation};
    send.mockResolvedValueOnce(Response.json({status:"completed",output:[
      {type:"message",status:"completed",role:"assistant",content:[{type:"output_text",text:JSON.stringify(analysis)}]},
    ]}));
    const res = await handler({...member,body:JSON.stringify(request)});
    expect(parseLayoutReply(request,JSON.parse(res.body))).toMatchObject({answerability:"clarify",generation:{plan:analysis}});
  }
  expect(send).toHaveBeenCalledTimes(6);
  for (const readiness of ["partial","unsupported"]) {
    decisions({answerability:"clarify",readiness});
    expect(JSON.parse((await handler(member)).body)).not.toHaveProperty("generation");
  }
  expect(send).toHaveBeenCalledTimes(8);
});

it("keeps context out of Decisions and calls the read tool on a direct follow-up", async()=>{
  const selection = {places:["マルート前","マリエ富山"],dates:["2026-12-26"],from:5,to:23,attribute:"全体"};
  const context = {selection,previous:{scope:selection,operation:"max_gap"},followUp:"reverse"};
  decisions({answerability:"direct"});
  send.mockResolvedValueOnce(Response.json({status:"completed",output:[
    {type:"function_call",name:"read_passages",arguments:JSON.stringify(plan)},
  ]}));
  const res = await handler({...member,body:JSON.stringify({...body,text:"逆に一番近いのは？",context})});
  expect(JSON.parse(res.body).generation).toEqual({plan});
  const inputs = send.mock.calls.map(([,init])=>JSON.parse(JSON.parse(String(init?.body)).input));
  expect(inputs[0]).not.toHaveProperty("context");
  expect(inputs[1].context).toEqual(context);
});

it("keeps Decisions without spending a Responses slot even for an older client with the model configured",async()=>{
  vi.stubEnv("ASSIST_RESPONSES_ENABLED",undefined);
  for (const answerability of ["clarify","reasoning"]) {
    decisions({answerability});
    const response = await handler(member);
    expect(JSON.parse(response.body)).toEqual({...layout,answerability});
  }
  expect(send.mock.calls.map(([url])=>url)).toEqual(Array(2).fill("https://api.openai.com/v1/decisions"));
  expect(DynamoDBClient.prototype.send).toHaveBeenCalledTimes(2);
});
