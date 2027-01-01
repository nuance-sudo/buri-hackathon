// Run after the root build. No network, credentials or persistent writes.
import assert from "node:assert/strict";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {InMemoryTransport} from "@modelcontextprotocol/sdk/inMemory.js";
import {tools} from "./server.ts";
import sample from "./sample-hours.json" with {type:"json"};
import {receipt} from "../../dist/events/receipt.js";
import {mapData} from "../../dist/events/processor.js";

const saved = new Map();
const server = tools(async (key, body) => {
  if (saved.has(key)) return "duplicate";
  saved.set(key,body);
  return "saved";
}, true);
const client = new Client({name:"hours-check",version:"1"});
const [a,b] = InMemoryTransport.createLinkedPair();
await server.connect(b);
await client.connect(a);
try {
  // Use an ordinary run ID in memory because the production reader rejects test-.
  const args = {...sample,run_id:"synthetic-hours"};
  for (const expected of ["saved","duplicate"]) {
    const response = await client.callTool({name:"save_event_candidates",arguments:args});
    const result = JSON.parse(response.content[0].text);
    assert.equal(result.storage,"memory");
    assert.equal(result.result,expected);
  }
  assert.equal(saved.size,1);
  const raw = JSON.parse([...saved.values()][0]);
  const {hours,data} = mapData([receipt.parse(raw)]);
  assert.equal(hours.length,1);
  assert.equal(hours[0].occurrenceId,data.rows[0].occurrenceId);
  assert.deepEqual(hours[0].hourRules.sort((x,y)=>x.id.localeCompare(y.id)),sample.items[0].hourRules);
  assert.ok(!JSON.stringify(data).includes("hourRules"));
  console.log("PASS MCP -> receipt v2 -> 5 rules for one occurrence; public v1 unchanged");
} finally {
  await client.close();
  await server.close();
}
