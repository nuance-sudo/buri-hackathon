import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dayAheadInputs, readDayAhead } from "./day-ahead.js";
import { digest, timestampJst } from "./receipts.js";
import { cameras } from "./runtime.js";
import { isIsoDate } from "../contracts/dates.js";

type Labels = Partial<Record<"previous" | "current", {setting:string; format:string}>>;
type Series = Record<string, (number|null)[]>;
interface Notice { source:string; state?:string; fetched?:string; sha256?:string; error?:string }
interface Input { day:string; cutoff_jst:string; input_sha256:string; sources:Record<string,Notice> }
interface Output {
  decisions:Labels; predictions:Series; revision:string; decider_revision:string; model:string;
  gpu:string; seconds:number;
}
export interface Gpu extends Input, Output { issued_at_jst:string; content_sha256:string }
const path = (root:string, day:string) => join(root,"day-ahead",day,"gpu.json");
const clock = () => timestampJst(new Date().toISOString());
const tomorrow = (issued:string) => new Date(Date.parse(issued.slice(0,10)) + 86400000).toISOString().slice(0,10);
const names = (obj:object) => Object.keys(obj).sort().join(",");
const hex = /^[a-f0-9]{64}$/;

function validate(data: Omit<Gpu, "content_sha256">) {
  if (data.model !== "amazon/chronos-3-base" || data.revision !== "82143e8cca0640097599f53020829e66423e1f20" ||
      data.decider_revision !== "4d27d8d7edcfd6616806c8684e20e2673684e283" ||
      tomorrow(timestampJst(data.issued_at_jst)) !== data.day ||
      timestampJst(data.cutoff_jst) > timestampJst(data.issued_at_jst) ||
      tomorrow(timestampJst(data.cutoff_jst)) !== data.day || !hex.test(data.input_sha256) ||
      names(data.predictions) !== cameras.map(c=>c.location_id).sort().join(",") ||
      names(data.sources) !== "current,previous") throw new Error("Invalid GPU forecast metadata");
  for (const counts of Object.values(data.predictions)) {
    if (!Array.isArray(counts) || counts.length !== 24 ||
        counts.some(v => v !== null && (typeof v !== "number" || !Number.isFinite(v) || v < 0))) {
      throw new Error("Invalid GPU counts");
    }
  }
  for (const key of ["previous","current"] as const) {
    const source = data.sources[key], label = data.decisions[key];
    if (source.source !== "https://burikaigi.dev/" + (key === "previous" ? "2026/" : "") ||
        Boolean(source.state) !== Boolean(label)) throw new Error("Announcement mismatch");
    if (!label) continue;
    if (!source.fetched || !hex.test(source.sha256 ?? "") || Date.parse(source.fetched) > Date.parse(data.issued_at_jst) ||
        !Number.isFinite(Date.parse(source.fetched)) ||
        !["indoor","outdoor","covered","unknown"].includes(label.setting) ||
        !["walk_in","seated","unknown"].includes(label.format)) throw new Error("Invalid Decider result");
  }
}

export function readGpu(root:string, day:string):Gpu|undefined {
  if (!isIsoDate(day)) throw new Error("Invalid GPU target");
  if (!existsSync(path(root,day))) return;
  const doc:Gpu = JSON.parse(readFileSync(path(root,day),"utf8"));
  const {content_sha256, ...body} = doc;
  if (body.day !== day || digest(JSON.stringify(body)) !== content_sha256) throw new Error("GPU digest mismatch");
  validate(body);
  return doc;
}

function history(root:string, cutoff:string) {
  const {contexts,inputs} = dayAheadInputs(root,cameras,cutoff.slice(0,10),cutoff);
  return { contexts, input_sha256:digest(JSON.stringify(inputs)) };
}

export function prepareGpu(root:string, through:string) {
  const start = clock(), day = tomorrow(start);
  if (day > through || readGpu(root,day)) return {skip:true,day};
  const initial = join(root,"day-ahead",day,"gold_forecast.json");
  const cutoff_jst = existsSync(initial) ? readDayAhead(root,day).cutoff_jst : start;
  const {contexts,input_sha256} = history(root,cutoff_jst);
  const sources:Record<string,Notice> = JSON.parse(execFileSync("python3",["-m","tools.forecast.event_labels"],{
    encoding:"utf8", timeout:35000, stdio:["ignore","pipe","inherit"],
  }));
  const notices = Object.fromEntries(Object.entries(sources).filter(([,s])=>s.state).map(([k,s])=>[k,s.state]));
  return {meta:{day,cutoff_jst,input_sha256,sources},payload:{contexts,notices}};
}

export function saveGpu(root:string, through:string, meta:Input, output:Output) {
  const issued_at_jst = clock();
  if (meta.day !== tomorrow(issued_at_jst) || meta.day > through) throw new Error("GPU issue window closed");
  const body = {...meta,...output,issued_at_jst};
  validate(body);
  const {contexts,input_sha256} = history(root,body.cutoff_jst);
  if (body.day !== meta.day || body.input_sha256 !== input_sha256) throw new Error("GPU history changed");
  for (const [site,counts] of Object.entries(body.predictions)) {
    const known = contexts[site].some(v => v !== null);
    if (counts.some(v => known !== (v !== null))) throw new Error("GPU coverage mismatch");
  }
  const content_sha256 = digest(JSON.stringify(body));
  mkdirSync(join(root,"day-ahead",body.day),{recursive:true});
  writeFileSync(path(root,body.day),JSON.stringify({...body,content_sha256})+"\n",{flag:"wx"});
  return {day:body.day,issued_at_jst,content_sha256,available:Object.values(body.predictions).flat().filter(v=>v!==null).length,
    decisions:body.decisions,seconds:body.seconds,gpu:body.gpu};
}
