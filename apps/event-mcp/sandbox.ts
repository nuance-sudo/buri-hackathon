// Disposable Grok Bot smoke test. No AWS clients, credentials or persistent storage.
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import sample from "./sample.json" with {type:"json"};
import { tools } from "./server.ts";
const seen = new Set<string>();
const server = tools(async key => {
  if (seen.has(key)) return "duplicate";
  if (seen.size >= 100) throw Error("Restart the sandbox");
  seen.add(key);
  return "saved";
}, true);

async function main() {
  const [, , flag, path] = process.argv;
  if (!flag) return server.connect(new StdioServerTransport());
  if (flag === "--sample") return console.log(JSON.stringify(sample,null,2));
  if (flag !== "--smoke" && !(flag === "--validate" && path)) throw Error("Use --smoke, --sample or --validate FILE");
  const client = new Client({name:"local-check",version:"2"});
  const [a,b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  try {
    const input = flag === "--smoke" ? sample : JSON.parse(readFileSync(path,"utf8"));
    if (Buffer.byteLength(JSON.stringify(input)) > 260000) throw Error("Split batch before sending");
    const {tools: registered} = await client.listTools();
    console.log("tools",registered.map(t=>t.name));
    for (const expected of ["saved","duplicate"]) {
      const response = await client.callTool({name:"save_event_candidates",arguments:input});
      const result = (response.content as {text:string}[])[0].text;
      console.log(result);
      if (response.isError || JSON.parse(result).result !== expected) throw Error("Check event data");
    }
  } finally {
    await client.close();
    await server.close();
  }
}
main().catch(e=>{ console.error(e.message); process.exitCode=1; });
