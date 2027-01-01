// Build the private decision list locally. Publication is a separate deployment step.
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fromIni } from "@aws-sdk/credential-provider-ini";
import { readDecisionKey } from "../conversation/models.js";
import { receipt } from "./receipt.js";
import { mapData } from "./processor.js";
import { rankedCandidates, parseRelation, applyJudgments, type Judgment, type Pair } from "./matching.js";

export async function shadow(pairs: Iterable<Pair>, dir:string, limit:number,
    decide:(body:string,signal:AbortSignal)=>Promise<unknown>, signal:AbortSignal) {
  if (!Number.isSafeInteger(limit) || limit<0 || limit>100) throw Error("Invalid decision limit");
  await mkdir(dir,{recursive:true,mode:0o700});
  // A previous Lambda archive may be the only copy in a fresh worktree.
  const saved=await readFile(join(dir,"event-decisions.json"),"utf8").catch(err=>{
    if (err.code!=="ENOENT") throw err;
    return "[]";
  });
  const packaged=new Map<string,string>();
  for (const {key,result} of JSON.parse(saved)) {
    if (packaged.has(key)) throw Error("Duplicate cached decision");
    packaged.set(key,result);
  }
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
    if (existing!==undefined || packaged.has(key)) {
      const previous=existing!==undefined ? JSON.parse(existing) : {key,version,result:packaged.get(key)};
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
  const report=await shadow(rankedCandidates(rows),dir,Number(max),async(body,signal)=>{
    key??=await readDecisionKey({region:"ap-northeast-1",credentials:fromIni({profile}),
      maxAttempts:1,ignoreConfiguredEndpointUrls:true},arn!,signal);
    const response=await fetch("https://api.openai.com/v1/decisions",{method:"POST",redirect:"error",signal,
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+key},body});
    if (!response.ok) throw Error("Decision HTTP "+response.status);
    return response.json();
  },AbortSignal.timeout(120000));
  const merged=applyJudgments(rows,report.judgments);
  await writeFile(join(dir,"map-events.json"),JSON.stringify({version:1,rows:merged}),{mode:0o600});
  await writeFile(join(dir,"event-decisions.json"),JSON.stringify(report.judgments),{mode:0o600});
  console.log(JSON.stringify({...report,projects:new Set(rows.map(r=>r.eventId)).size,
    mergedProjects:new Set(merged.map(r=>r.eventId)).size}));
  if (report.failed) process.exitCode=1;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) await run(process.argv.slice(2));
