// Only copy fingerprints and labels. Never package receipts or local map files.
import { readFile, writeFile, rm } from "node:fs/promises";

const source = process.env.EVENT_DECISIONS_FILE || ".artifacts/event-decisions/event-decisions.json";
const target = "dist/event-processor/event-decisions.json";
const body = await readFile(source,"utf8").catch(error=>{
  if (error.code !== "ENOENT" || process.env.EVENT_DECISIONS_FILE) throw error;
});
if (body === undefined) {
  await rm(target,{force:true});
  console.warn("No event decisions supplied. This build uses exact matching only.");
} else {
  const labels = new Set(["same","same_multi_venue","different","related","uncertain","failed"]);
  const seen = new Set();
  const entries = JSON.parse(body);
  if (!Array.isArray(entries)) throw Error("Expected a decision list");
  const decisions = entries.map(({key,result})=>{
    if (typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key) || seen.has(key) || !labels.has(result))
      throw Error("Invalid or duplicate event decision");
    seen.add(key);
    return {key,result};
  });
  await writeFile(target,JSON.stringify(decisions));
  console.log("Packaged event decisions",decisions.length);
}
