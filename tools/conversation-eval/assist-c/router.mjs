import { DuckDBInstance, listValue } from "@duckdb/node-api";
import { resolve } from "node:path";
import { chooseRoute, toolsFor } from "../../../dist/conversation/assist-c.js";

function terms(s) {
  const q=s.normalize("NFKC").toLowerCase().replace(/[ぁ-ん]/g,c=>String.fromCharCode(c.charCodeAt(0)+96))
    .replace(/[\p{P}\p{S}\s]+/gu,"");
  return [...new Set(Array.from(q.slice(1),(_,i)=>q.slice(i,i+2)))].join(" ");
}

// One in-memory index per evaluation session. Only a trusted local extension path is accepted.
export async function createRouter(path) {
  const db=await DuckDBInstance.create(":memory:",{threads:"1"});
  const c=await db.connect();
  const close=()=>{ c.closeSync(); db.closeSync(); };
  try {
    await c.run("LOAD '"+resolve(path).replaceAll("'","''")+"'");
  } catch(e) { close(); throw e; }
  let previous, statement, queue=Promise.resolve();
  async function search(text,docs) {
    const bodies=docs.map(d=>[...new Set([d.name,...d.aliases??[]])].map(terms).join(" "));
    const key=JSON.stringify(bodies);
    if (key!==previous) {
      previous=undefined;
      await c.run("create or replace table kb as select ord-1 as id,body from unnest($1::varchar[]) with ordinality t(body,ord)",[listValue(bodies)]);
      await c.run("pragma create_fts_index('kb','id','body',overwrite=1,stemmer='none',stopwords='none',ignore='[^一-龥ぁ-んァ-ンーa-z0-9]+',strip_accents=0)");
      statement=await c.prepare("select id from (select id,fts_main_kb.match_bm25(id,$1) score from kb) where score is not null order by score desc,id limit 3");
      previous=key;
    }
    statement.bindVarchar(1,terms(text));
    const result=await statement.runAndReadAll();
    return result.getRows().map(([id])=>Number(id));
  }
  return {close, async run(input,docs,decide,signal) {
    const start=performance.now();
    const route=await chooseRoute(input,decide);
    const decisionMs=performance.now()-start;
    signal?.throwIfAborted();
    const tools=toolsFor(route,input.current);
    const lookup=tools.includes("search_knowledge") && docs.length>0;
    let ids=[];
    if(lookup) {
      const pending=queue.then(()=>search(input.text,docs));
      queue=pending.catch(()=>{});
      ids=await pending;
    }
    signal?.throwIfAborted();
    return {route,tools,ids,decisionMs,totalMs:performance.now()-start};
  }};
}
