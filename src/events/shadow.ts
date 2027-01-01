// Local aggregation job only. Never write to the public bucket or change the
// map published by the collection Lambda.
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fromIni } from "@aws-sdk/credential-provider-ini";
import { readDecisionKey } from "../conversation/models.js";
import { receipt } from "./receipt.js";
import { mapData } from "./processor.js";
import { candidates, parseRelation, preview, type Judgment, type Pair } from "./matching.js";

export async function shadow(pairs: Iterable<Pair>, dir:string, limit:number,
    decide:(body:string,signal:AbortSignal)=>Promise<unknown>, signal:AbortSignal) {
  if (!Number.isSafeInteger(limit) || limit<0 || limit>100) throw Error("Invalid decision limit");
  await mkdir(dir,{recursive:true,mode:0o700});
  const judgments:Judgment[]=[];
  let attempts=0, cached=0, skipped=0, failed=0;
  let stopped=false;
  for (const {key,version,body} of pairs) {
    signal.throwIfAborted();
    const path=join(dir,key+".json");
    const record={key,version,at:new Date().toISOString()};
    const existing=await readFile(path,"utf8").catch(err=>{
      if (err.code!=="ENOENT") throw err;
      return undefined;
    });
    if (existing!==undefined) {
      const previous=JSON.parse(existing);
      if (previous.key!==key || previous.version!==version) throw Error("Invalid decision cache");
      if (previous.result==="failed") { skipped++; continue; }
      const result=parseRelation({answers:[{name:"relation",type:"choice",choice:previous.result}]});
      judgments.push({key,result});
      cached++;
      continue;
    }
    if (attempts>=limit || stopped) { skipped++; continue; }
    // Keep the exclusive reservation even after completion. Concurrent workers
    // which read a cache miss before publication cannot acquire it later.
    try {
      await writeFile(path+".attempt",JSON.stringify(record),{flag:"wx",mode:0o600});
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code!=="EEXIST") throw err;
      skipped++;
      continue;
    }
    attempts++;
    let result: Judgment["result"];
    try {
      result=parseRelation(await decide(body,AbortSignal.any([signal,AbortSignal.timeout(15000)])));
    } catch {
      result="failed";
      failed++;
      stopped=true;
    }
    await writeFile(path+".tmp",JSON.stringify({...record,result}),{mode:0o600,flag:"wx"});
    await rename(path+".tmp",path);
    judgments.push({key,result});
  }
  return {judgments,attempts,cached,skipped,failed};
}

async function run([dir,max,...paths]:string[]) {
  if (!dir || !/^\d+$/.test(max) || !paths.length) throw Error("Expected cache-dir max-calls receipt.json ...");
  const files=await Promise.all(paths.map(async p=>receipt.parse(JSON.parse(await readFile(p,"utf8")))));
  const rows=mapData(files.sort((a,b)=>(b.fetched_at??"").localeCompare(a.fetched_at??""))).data.rows;
  const profile=process.env.CONVERSATION_PROFILE, arn=process.env.OPENAI_SECRET_ARN;
  if (Number(max)>0 && (!profile || profile==="default" || !arn ||
      !/^arn:aws:secretsmanager:ap-northeast-1:\d{12}:secret:openai\/buri-[\w-]+$/.test(arn))) throw Error("Dedicated profile and secret required");
  let key:string|undefined;
  const report=await shadow(candidates(rows),dir,Number(max),async(body,signal)=>{
    key??=await readDecisionKey({region:"ap-northeast-1",credentials:fromIni({profile}),
      maxAttempts:1,ignoreConfiguredEndpointUrls:true},arn!,signal);
    const response=await fetch("https://api.openai.com/v1/decisions",{method:"POST",redirect:"error",signal,
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+key},body});
    if (!response.ok) throw Error("Decision HTTP "+response.status);
    return response.json();
  },AbortSignal.timeout(120000));
  const simulated=preview(rows,report.judgments);
  console.log(JSON.stringify({...report,projects:new Set(rows.map(r=>r.eventId)).size,
    previewProjects:new Set(simulated.map(r=>r.eventId)).size}));
  if (report.failed) process.exitCode=1;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) await run(process.argv.slice(2));
