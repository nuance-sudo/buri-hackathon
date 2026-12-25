// Run from the repository root. The expected answers never enter the Web Function.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, readFileSync } from "node:fs";
import { cases } from "./cases.mjs";
import { task } from "./choices.mjs";
import { engine, weights } from "./engine.mjs";
import { server } from "./web.mjs";

const [mode, ...args] = process.argv.slice(2);
const reverse = new Map([["--reverse", true], ["--order-only", "order"], ["--letters-only", "letters"]]).get(args.at(-1)) ?? false;
if (reverse) args.pop();
const batch = cases(reverse);
const emit = row => console.log(JSON.stringify(row));

async function local(quant, bin, file) {
  const digest = createHash("sha256");
  for await (const part of createReadStream(file)) digest.update(part);
  assert.equal(digest.digest("hex"), weights[quant], "Model checksum mismatch");
  const model = engine(bin, file, quant);
  const http = server(model).listen(0, "127.0.0.1");
  await once(http, "listening");
  try {
    for (const { request } of batch) {
      const start = performance.now();
      const response = await fetch("http://127.0.0.1:" + http.address().port + "/choose", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
      });
      if (!response.ok) throw new Error("POST /choose failed: " + response.status);
      const row = await response.json();
      emit({ ...row, elapsedMs: Math.round(performance.now() - start) });
    }
  } finally {
    http.close();
    model.close();
  }
}

function read(file, reversed) {
  const rows = readFileSync(file, "utf8").trim().split(/\r?\n/).map(JSON.parse);
  assert.equal(rows.length, batch.length, "Partial or extra results");
  return cases(reversed).map(({ request, category, expected }, i) => {
    const { hash, choices, question } = task(request);
    const row = rows[i];
    assert.equal(row.hash, hash, "Stale or reordered request " + (i + 1));
    assert.equal(row.quant, rows[0].quant);
    assert.equal(row.build, rows[0].build);
    assert.ok(Object.hasOwn(weights, row.quant) || row.quant === "Decisions");
    assert.ok(Number.isFinite(row.elapsedMs) && row.elapsedMs >= 0);
    const idx = question.choices.findIndex(c => c.value === row.letter);
    assert.ok(idx >= 0 && row.choice === choices[idx].id, "Unverified candidate");
    return { ...row, expected, category, included: choices.some(c => c.id === expected) };
  });
}

if (mode === "requests" && !args.length) {
  for (const { request } of batch) emit(request);
} else if (mode === "local" && args.length === 3) {
  await local(...args);
} else if (mode === "score" && [1, 2].includes(args.length) && (!reverse || args.length === 2)) {
  const forward = read(args[0], false);
  const back = args[1] && read(args[1], reverse === false ? true : reverse);
  if (back) {
    assert.equal(forward[0].quant, back[0].quant);
    assert.equal(forward[0].build, back[0].build);
  }
  const result = execFileSync(process.env.STICKLER_PYTHON || "python3", ["tools/stickler/lfm.py"],
    { input: JSON.stringify({ forward, back }), encoding: "utf8" });
  process.stdout.write(result);
} else {
  throw new Error("Use requests [--reverse], local QUANT BINARY MODEL [--reverse], or score FILE [REVERSED_FILE [--order-only | --letters-only]]");
}
