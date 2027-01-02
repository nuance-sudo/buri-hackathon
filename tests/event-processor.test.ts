import { receipt } from "../src/events/receipt.js";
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
  vi.stubEnv("EVENT_BUCKET","private").stubEnv("EVENT_OUTPUT_BUCKET","map-snapshots");
  const send = vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({Contents:[],NextContinuationToken:"p2"})
    .mockResolvedValueOnce({Contents:[{Key:key}]}).mockRejectedValueOnce(Error("unavailable"));
  vi.spyOn(S3Client.prototype,"send").mockImplementation(send);
  for(const name of [key.replace("/raw/","/test/"),"events/derived/map-events.json",key.replace("2027","test-2027")])
    await rebuild(notice(name));
  expect(send).not.toHaveBeenCalled();
  await expect(rebuild(notice(key))).rejects.toThrow("unavailable");
  expect(send.mock.calls[2][0].input).toMatchObject({ContinuationToken:"p2"});
  expect(send).toHaveBeenCalledTimes(4);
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

it("publishes a legacy receipt and a new one without leaking receipt fields", async () => {
  vi.stubEnv("EVENT_BUCKET","private").stubEnv("EVENT_OUTPUT_BUCKET","map-snapshots");
  const web = {...file,discovered_by:"grok-web",items:[{...item,source_url:"https://example.org/web",
    programme:[{kind:"exit",venue:item.venue,name:"退場開始",start_at:"2027-01-08T18:00:00+09:00",
      evidence:{source_url:"https://example.org/private-exit",source_kind:"venue",
        observed_at:"2027-01-01T09:00:00+09:00",published_at:null}}]}]};
  const body = (value:unknown) => ({Body:{transformToString:async()=>JSON.stringify(value)}});
  const send = vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({Contents:[{Key:key}]})
    .mockResolvedValueOnce(body({...file,verification:"pending"}))
    .mockResolvedValueOnce({Contents:[{Key:key.replace("grok-x","grok-web")}]})
    .mockResolvedValueOnce(body(web)).mockResolvedValueOnce({});
  vi.spyOn(S3Client.prototype,"send").mockImplementation(send);
  await rebuild(notice(key));
  expect(send.mock.calls[0][0].input.Bucket).toBe("map-snapshots");
  expect([1,2,3,4].map(i=>send.mock.calls[i][0].input.Bucket)).toEqual(["private","private","private","private"]);
  const output = send.mock.calls[5][0].input;
  expect(output.Bucket).toBe("map-snapshots");
  expect(output.IfNoneMatch).toBe("*");
  expect(output.Key).toBe("events/derived/map-events.json");
  expect(JSON.parse(output.Body).rows[0].sources).toHaveLength(2);
  expect(output.Body).not.toMatch(/verification|pending|run_id|observations|programme|evidence|private-exit|18:00:00/);
});

it("applies explicit corrections newest first and preserves other performances", () => {
  const early = {...item,start_at:"2027-01-08T10:00:00+09:00"};
  const late = {...item,start_at:"2027-01-08T15:00:00+09:00"};
  const cancel = {...file,items:[{...early,event_status:"cancelled"}]};
  const previous = {...file,items:[early,late]};
  const result = mapData([cancel,previous]);
  expect(result.data.rows.map(r=>r.item.start_at)).toEqual([late.start_at]);
  expect(mapData([cancel,{...file,items:[early]}])).toMatchObject({removed:1,data:{rows:[]}});
  const moved = {...item,event_status:"changed",previous_date:item.date,date:"2027-01-09"};
  expect(mapData([{...file,items:[moved]},file]).data.rows.map(r=>r.item.date)).toEqual([moved.date]);
  expect(mapData([file,{...file,items:[{...item,event_status:"postponed"}]}]).data.rows).toHaveLength(1);
});

it("rebuilds against a new ETag after a conflicting write", async () => {
  vi.stubEnv("EVENT_BUCKET","private").stubEnv("EVENT_OUTPUT_BUCKET","map-snapshots");
  const output = "events/derived/map-events.json";
  const send = vi.fn();
  for (const etag of ["old","new"]) {
    send.mockResolvedValueOnce({Contents:[{Key:output,ETag:etag}]})
      .mockResolvedValueOnce({Contents:[{Key:key}]})
      .mockResolvedValueOnce({Body:{transformToString:async()=>JSON.stringify(file)}})
      .mockResolvedValueOnce({});
    if (etag==="old") send.mockRejectedValueOnce({$metadata:{httpStatusCode:412}});
    else send.mockResolvedValueOnce({});
  }
  vi.spyOn(S3Client.prototype,"send").mockImplementation(send);
  await rebuild(notice(key));
  expect(send.mock.calls[4][0].input.IfMatch).toBe("old");
  expect(send.mock.calls[9][0].input.IfMatch).toBe("new");
  expect(send.mock.calls[4][0].input.Bucket).toBe("map-snapshots");
  expect(send.mock.calls[9][0].input.Bucket).toBe("map-snapshots");
});

it("throws before any S3 call when the output bucket is missing or equals the input", async () => {
  const send = vi.fn();
  vi.spyOn(S3Client.prototype,"send").mockImplementation(send);
  vi.stubEnv("EVENT_BUCKET","private").stubEnv("EVENT_OUTPUT_BUCKET","");
  await expect(rebuild(notice(key))).rejects.toThrow("EVENT_OUTPUT_BUCKET is required");
  vi.stubEnv("EVENT_OUTPUT_BUCKET","private");
  await expect(rebuild(notice(key))).rejects.toThrow("must differ");
  expect(send).not.toHaveBeenCalled();
});

it("uses packaged decisions on every rebuild without exposing them or merging revised inputs", async()=>{
  const {mkdtemp,writeFile,rm}=await import("node:fs/promises");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const {candidates}=await import("../src/events/matching.js");
  const root=await mkdtemp(join(tmpdir(),"map-event-package-"));
  try {
    vi.stubEnv("LAMBDA_TASK_ROOT",root).stubEnv("EVENT_BUCKET","private").stubEnv("EVENT_OUTPUT_BUCKET","map-snapshots");
    const pair={...file,items:[{...item,name:"蟹フェア"},{...item,name:"マリエとやま 蟹フェア"}]};
    const [match]=candidates(mapData([pair]).data.rows);
    await writeFile(join(root,"event-decisions.json"),JSON.stringify([{key:match.key,result:"same"}]));
    const send=vi.fn();
    vi.spyOn(S3Client.prototype,"send").mockImplementation(send);
    for (const changed of [false,true]) {
      if (changed) pair.items[0].source_url="https://example.org/changed";
      send.mockResolvedValueOnce({}).mockResolvedValueOnce({Contents:[{Key:key}]})
        .mockResolvedValueOnce({Body:{transformToString:async()=>JSON.stringify(pair)}})
        .mockResolvedValueOnce({}).mockResolvedValueOnce({});
      await rebuild(notice(key));
      const body=send.mock.calls.at(-1)![0].input.Body;
      const result=JSON.parse(body);
      expect(result.rows).toHaveLength(changed?2:1);
      if (!changed) expect(result.rows[0].aliases).toEqual(["蟹フェア"]);
      expect(body).not.toContain(match.key);
    }
  } finally {await rm(root,{recursive:true});}
});

it("accepts up to 100 events per Web receipt before aggregation", () => {
  const web = {...file, discovered_by:"grok-web"};
  const items = Array.from({length:100}, (_, i) => ({...item, name:"催し"+i}));
  const parsed = receipt.parse({...web, items});
  expect(mapData([parsed]).data.rows).toHaveLength(100);
  expect(receipt.safeParse({...web, items:[...items, item]}).success).toBe(false);
});
