import { afterEach, expect, it, vi } from "vitest";
import { S3Client } from "@aws-sdk/client-s3";
import { handler as rebuild, mapData } from "../src/events/processor.js";
import { handler as preview } from "../src/api/toyama-lambda.js";

const item = {name:"公園の催し", venue:"城址公園", date:"2027-01-08", event_status:"scheduled",
  source_url:"https://example.org", observations:[{metric:"hidden"}]};
const file = {version:2,run_id:"20270101-0800",discovered_by:"grok-x",status:"success",items:[item]};
const key = "events/raw/grok-x/20270101-0800/"+"a".repeat(64)+".json";
const notice = (name:string) => ({Records:[{s3:{bucket:{name:"private"},object:{key:name}}}]});
const request = {headers:{origin:"https://preview.invalid"}, requestContext:{
  http:{method:"GET",path:"/event-areas"},
  authorizer:{jwt:{claims:{token_use:"access", client_id:"local"},scopes:["toyama-preview/read"]}},
}};
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs()});

it("merges runs, drops unknown venues and exposes only map fields",()=>{
  const next = {...file,run_id:"20270102-0800",items:[{...item,source_url:"https://example.org/2"},
    {...item,venue:"不明"}]};
  const {data}=mapData([file,next,file]);
  expect(data.rows).toHaveLength(1);
  expect(data.rows[0].sources).toHaveLength(2);
  expect(JSON.stringify(data)).not.toMatch(/observations|run_id|hidden|source_url/);
});
it("ignores test and output keys, follows pages and never replaces the feed after a failed read",async()=>{
  vi.stubEnv("EVENT_BUCKET","private");
  const send = vi.fn().mockResolvedValueOnce({Contents:[],NextContinuationToken:"p2"})
    .mockResolvedValueOnce({Contents:[{Key:key}]}).mockRejectedValueOnce(Error("unavailable"));
  vi.spyOn(S3Client.prototype,"send").mockImplementation(send);
  for(const name of [key.replace("/raw/","/test/"),"events/derived/map-events.json",key.replace("2027","test-2027")])
    await rebuild(notice(name));
  expect(send).not.toHaveBeenCalled();
  await expect(rebuild(notice(key))).rejects.toThrow("unavailable");
  expect(send.mock.calls[1][0].input).toMatchObject({ContinuationToken:"p2"});
  expect(send).toHaveBeenCalledTimes(3);
});
it("checks preview claims, origin and method before reading the derived object",async()=>{
  vi.stubEnv("ALLOWED_ORIGIN",request.headers.origin).stubEnv("PREVIEW_CLIENT_ID","local")
    .stubEnv("PUBLIC_EVENT","").stubEnv("EVENT_BUCKET","");
  const send = vi.fn().mockResolvedValueOnce({Body:{transformToString:async()=>"{}"}})
    .mockRejectedValueOnce(Error("private details"));
  vi.spyOn(S3Client.prototype,"send").mockImplementation(send);
  expect((await preview(request)).statusCode).toBe(404);
  vi.stubEnv("EVENT_BUCKET","private");
  expect((await preview({...request,headers:{}})).statusCode).toBe(403);
  expect((await preview({...request,requestContext:{http:request.requestContext.http}})).statusCode).toBe(401);
  expect((await preview({...request,rawPath:"/event/event-areas"})).statusCode).toBe(403);
  expect((await preview({...request,requestContext:{...request.requestContext,
    http:{...request.requestContext.http,method:"POST"}}})).statusCode).toBe(404);
  expect(send).not.toHaveBeenCalled();
  expect(await preview(request)).toMatchObject({statusCode:200,headers:{"cache-control":"private, no-store"}});
  expect(send.mock.calls[0][0].input).toEqual({Bucket:"private",Key:"events/derived/map-events.json"});
  expect(await preview(request)).toMatchObject({statusCode:503,body:"{}"});
});
