// Benchmark only. No credentials, free-form LLM proxy, map writes or upstream API calls.
import { createServer } from "node:http";
import { validInput } from "./choices.mjs";

export function server(model) {
  return createServer(async (req, res) => {
    const reply = (status, obj = {}) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(obj));
    };
    if (req.method !== "POST" || req.url !== "/choose") return reply(404);
    if (req.headers["content-type"]?.split(";")[0] !== "application/json") return reply(415);
    let input;
    try {
      let size = 0;
      const parts = [];
      for await (const part of req) {
        size += part.length;
        if (size > 4096) return reply(413);
        parts.push(part);
      }
      input = JSON.parse(Buffer.concat(parts).toString("utf8"));
    } catch { return reply(400); }
    if (!validInput(input)) return reply(400);
    try { reply(200, await model.choose(input)); }
    catch { reply(503); }
  });
}
