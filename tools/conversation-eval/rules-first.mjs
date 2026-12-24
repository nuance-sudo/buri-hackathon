// Public build against a closed transport. No account, provider or network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { build } from "esbuild";
import { expectedTool, turn } from "../../dist/conversation/contract.js";
import { routeTurn } from "../../dist/conversation/router.js";
import { fixture, replay } from "./replay.mjs";

import { directReply, directRequest } from "../../dist/conversation/direct-request.js";
import { purposeQuestion } from "../../dist/conversation/models.js";

// Optional replay of recorded Decisions choices. Missing records are fatal.
const file = process.argv[2];
const records = new Map(file ? readFileSync(file, "utf8").trim().split("\n").map(line => {
  const record = JSON.parse(line);
  return [record.id, record.firstFields];
}) : []);
const routing = new Map(process.argv[3] ? readFileSync(process.argv[3], "utf8").trim().split("\n").map(line => {
  const row = JSON.parse(line);
  return [row.id, row];
}) : []);
const { dispatchRequest, dispatch } = await import("../../dist/conversation/dispatch.js");
const root = resolve(".artifacts/conversation");
mkdirSync(root, { recursive: true });
const out = mkdtempSync(root + "/rules-");
console.log(out);
const hash = createHash("sha256").update(readFileSync("tools/conversation-eval/unseen-01.ts")).digest("hex");
assert.equal(hash, "9c9685e2f47c212c72ba52d42ca2871f56dc0f0cee7ca50530b5b9fef7fd9d0f");
const origin = "https://example.fn.lambda-web.ap-northeast-1.on.aws";
async function bundle(name, contents) {
  const outfile = out + "/" + name + ".cjs";
  await build({ stdin: { contents, resolveDir: process.cwd() }, bundle: true, platform: "node", outfile,
    define: { "import.meta.env": JSON.stringify({ VITE_PUBLIC_SITE: "true", VITE_DIRECT_SPANS: "true",
      VITE_DIALOGUE_ROUTING: String(!!routing.size), VITE_SELECTIVE_DECISIONS: String(!!file), VITE_CONVERSATION_ORIGIN: origin }) },
    banner: { js: "let transport; const fetch = (...args) => transport(...args);" } });
  return createRequire(import.meta.url)(outfile);
}
const data = await bundle("labels", `
  export { challenge } from "./tools/conversation-eval/routing-challenge.ts";
  export { rows } from "./tools/conversation-eval/unseen-01.ts";
  export { examples } from "./tools/conversation-eval/v3.ts";
`);
const app = await bundle("client", `
  export { createConversation } from "./apps/web/src/conversation/conversation.js";
  export { difficulty } from "./apps/web/src/conversation/difficulty.ts";
  export { resolveTurn, assertPlan } from "./apps/web/src/conversation/decision.ts";
  export { applyAutomatic } from "./apps/web/src/conversation/automatic.ts";
  export function setTransport(handler) { transport = handler; }
`);
const normalize = s => s.normalize("NFKC").replace(/[\s、。?!]/g, "");
const known = new Set(data.examples.map(r => normalize(r.text)));
assert.equal(new Set(data.rows.map(r => normalize(r.text))).size, 100);
assert.equal(data.rows.length, 100);
assert.ok(data.rows.every(r => !known.has(normalize(r.text))));
assert.equal(data.challenge.length, 24);
assert.equal(new Set([...data.rows, ...data.challenge].map(r => normalize(r.text))).size, 124);
assert.ok(data.challenge.every(r => !known.has(normalize(r.text))));
for (const [stage, rows] of Object.entries({ regression: data.examples.filter(r => r.split === "holdout"), new01: data.rows, challenge: data.challenge })) {
  if (file && !rows.some(r => records.has(r.id))) continue;
  const results = [];
  for (const { id, text, history, base } of rows) {
    let first, risk, routed, transportError, calls = 0, delegated = null;
    const client = { ...app, resolveTurn(input) {
      first = input.req.purpose;
      risk = app.difficulty(input.text, input.req)?.reason;
      return app.resolveTurn({ ...input, auth: { token: "fixture" } });
    }, setTransport(handler) {
      app.setTransport((url, init) => {
        assert.equal(url, origin + "/conversation");
        return handler("./conversation", init).catch(error => { transportError = error; throw error; });
      });
    }};
    const result = await replay(client, { text, history, base }, async (body, signal) => {
      if (body.dispatch) {
        const row = routing.get(id);
        assert.ok(!risk && row?.success && row.text === text && row.choice !== "interpret", id);
        routed = row.choice;
        return dispatch(dispatchRequest.parse(body), async () => ({ route: { choice: routed } }),
          async () => { throw Error("No interpreter replay"); });
      }
      if (body.directSpans) {
        assert.ok(file && risk && records.has(id), id);
        const fields = records.get(id);
        return directReply(directRequest.parse(body), signal, purposeQuestion(), async (_, questions) =>
          Object.fromEntries(questions.map(({ name }) => {
            assert.ok(fields[name], id + " " + name);
            return [name, fields[name]];
          })));
      }
      const t = turn.parse(body);
      assert.equal(t.analysisOnly, true);
      const forbidden = async () => { throw Error("unexpected model call"); };
      return routeTurn(t, signal, { decide: forbidden, resolve: forbidden, review: forbidden,
        async analyze(input) {
          assert.equal(++calls, 1);
          delegated = input.need;
          return expectedTool(input);
        } });
    });
    if (transportError) throw transportError;
    if (file && risk) assert.equal(result.local, false);
    results.push({ id, routed, risk, first, final: result.localPurpose, answer: result.answer, delegated });
  }
  writeFileSync(out + "/" + stage + ".json", JSON.stringify({ hash, stage, selectiveReplay: !!file, results }, null, 2));
  // Preserve the first score. Independently check the area total against
  // raw observations, without using the app's aggregation or predictions.
  if (stage === "new01") {
    const data = fixture();
    const target = rows.find(r => r.id === "new01-12");
    const cameras = data.sites.filter(s => s.areaId === "2");
    const total = cameras.reduce((n, site) => n + data.days.get("2026-06-13").observe(site, 13, null), 0);
    assert.equal(cameras.length, 14);
    assert.equal(target.expected.value, 1680);
    assert.equal(total, 1858);
    writeFileSync(out + "/erratum.json", JSON.stringify({ id: target.id, value: total }));
  }
  execFileSync(process.env.STICKLER_PYTHON || "python3", ["tools/stickler/rules_first.py", out, stage],
    { input: JSON.stringify(rows), stdio: ["pipe", "inherit", "inherit"] });
}

if (file) assert.ok([...data.examples.filter(r => r.split === "holdout"), ...data.rows, ...data.challenge].some(r => records.has(r.id)));
