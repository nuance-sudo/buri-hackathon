import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import sources from "./sources.json" with { type: "json" };

import points from "./generated/points.json" with { type: "json" };

const venues = {
  station: ["富山駅南北自由通路", "富山駅北口広場", "富山駅南口広場", "マルート（MAROOT）", "マリエとやま", "とやマルシェ", "オーバード・ホール", "富岩運河環水公園"],
  sogawa: ["総曲輪通り", "富山大和", "グランドプラザ", "大手モール", "富山市民プラザ", "富山国際会議場", "西町", "中央通り", "富山城址公園"],
};
const label = z.string().trim().min(1).max(160);
const url = z.url({ protocol: /^https?$/ }).max(1500).refine(value => {
  if (!URL.canParse(value)) return false;
  const u = new URL(value);
  return !u.username && !u.password && u.hostname.includes(".");
});
const instant = z.iso.datetime({ offset: true });
const source = z.strictObject({
  name: label, url, area: z.enum(["station", "sogawa", "regional"]),
  kind: z.enum(["organizer", "venue", "calendar", "official_x", "other"]),
});
export const event = z.strictObject({
  name: label, venue: label, date: z.iso.date(),
  start_at: instant.nullish(), end_at: instant.nullish(),
  category: label.optional(), format: label.optional(),
  event_status: z.enum(["scheduled", "changed", "cancelled", "postponed"]),
  previous_date: z.iso.date().optional(), previous_venue: label.optional(),
  source_type: z.enum(["organizer_x", "venue_x", "public_x", "official_web", "other_web"]),
  source_url: url, official_url: url.nullish(), published_at: instant.nullish(),
  expected_attendance: z.number().int().nonnegative().nullish(),
  first_event_evidence: url.nullish(), is_first_event: z.boolean().nullish(),
}).refine(e => !e.is_first_event || e.first_event_evidence, "初開催の根拠URLが必要です")
  .refine(e => !e.start_at || jstDate(Date.parse(e.start_at)) === e.date, "開催日と開始日時が不一致です")
  .refine(e => !e.end_at || (e.start_at ? Date.parse(e.end_at) > Date.parse(e.start_at)
    : jstDate(Date.parse(e.end_at)) >= e.date), "終了日時を確認してください");

function jstDate(ms: number) {
  return new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
}
const run = {
  run_id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  status: z.enum(["success", "partial", "failed"]),
  failure: z.enum(["timeout", "access", "limit", "other"]).optional(),
};
const channel = z.enum(["grok-x", "grok-web"]);
const digest = (s: string) => createHash("sha256").update(s).digest();
type Put = (key: string, body: string) => Promise<"saved" | "duplicate">;
const reply = (value: unknown, isError = false) => ({
  isError, content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

function tools(put: Put) {
  const mcp = new McpServer({ name: "kanburi-events", version: "1.0.0" });
  mcp.registerTool("list_venues", {description: "検索範囲と会場例", inputSchema: {}}, async () => reply(venues));
  mcp.registerTool("list_sources", {description: "初期候補。巡回許可・確認状態は未判定", inputSchema: {}},
    async () => reply(sources));

  async function save(prefix: string, input: z.infer<z.ZodObject<typeof run>> & {items: unknown[]}) {
    if ((input.status === "success") === !!input.failure || (input.status === "failed" && input.items.length))
      return reply("partial/failed には failure が必要。failed は空配列", true);
    // Bind retry identity to validated content. Receipt time must not affect the key.
    const id = digest(JSON.stringify(input)).toString("hex");
    const key = "events/" + prefix + "/" + input.run_id + "/" + id + ".json";
    const body = JSON.stringify({version: 1, ...input, verification: "pending", fetched_at: new Date().toISOString()});
    try {
      return reply({result: await put(key, body), id, count: input.items.length});
    } catch {
      return reply("保存失敗。同じ引数で再送してください", true);
    }
  }
  mcp.registerTool("save_event_candidates", {
    description: "XとWebは別送。候補なしも実行ごとに保存",
    inputSchema: z.strictObject({...run, discovered_by: channel, items: z.array(event).max(50)}),
  }, async input => {
    const x = input.discovered_by === "grok-x";
    for (const e of input.items) {
      const u = new URL(e.source_url);
      const post = /(^|\.)(x|twitter)\.com$/.test(u.hostname) && /\/status\/\d+\/?$/.test(u.pathname);
      if (x !== post || x !== e.source_type.endsWith("_x") ||
        (e.published_at && Date.parse(e.published_at) > Date.now())) return reply("出典または公表時刻を確認してください", true);
    }
    const items = input.items.map(e => ({
      ...e, venue_reference: points.find(p => p.name === e.venue) ?? null,
    }));
    return save("raw/" + input.discovered_by, {...input, items});
  });
  mcp.registerTool("save_source_candidates", {
    description: "未登録の収集元候補。自動巡回は開始しない",
    inputSchema: z.strictObject({...run, items: z.array(source).max(50)}),
  }, async input => save("sources/candidates", input));
  mcp.registerTool("report_source_issue", {
    description: "初期候補のリンク切れ・移転・更新停止を報告",
    inputSchema: z.strictObject({...run, items: z.array(z.strictObject({
      url, issue: z.enum(["broken","moved","stale"]), replacement: url.optional(),
    })).max(50)}),
  }, async input => input.items.every(i => sources.some(s => s.url === i.url))
    ? save("sources/issues", input) : reply("初期候補のURLを指定してください", true));
  return mcp;
}

export function intake(secret: () => Promise<string>, put: Put) {
  return createServer(async (req, res) => {
    const stop = (code: number) => { res.writeHead(code).end(); };
    if (req.url !== "/mcp") return stop(404);
    if (req.headers.origin !== undefined) return stop(403);
    if (req.method !== "POST") return stop(405);
    const auth = req.headers.authorization;
    if (!auth?.startsWith("Bearer ")) return stop(401);
    try {
      const token = await secret();
      if (token.length < 32 || !timingSafeEqual(digest(auth), digest("Bearer " + token))) return stop(401);
      let size = 0;
      const buffers: Buffer[] = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 262144) return stop(413);
        buffers.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(buffers).toString("utf8")); }
      catch { return stop(400); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return stop(400);
      const mcp = tools(put);
      const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
      res.once("close", () => void mcp.close());
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) stop(503);
      else res.end();
    }
  });
}
