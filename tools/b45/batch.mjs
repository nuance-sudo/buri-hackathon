// The experiment is paired: a single decision is shared by both UIs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { b45Choices, b45Question, chooseB45 } from "../../dist/conversation/b45.js";
import { decisionBody, directLimits } from "../../dist/conversation/direct/request-size.mjs";
import { cases } from "./cases.mjs";

export const sha = value => createHash("sha256").update(value).digest("hex");
export const lines = rows => rows.map(r => JSON.stringify(r)).join("\n") + "\n";
const sizes = [5, 5, 5, 4, 3, 3, 5];
assert.deepEqual(cases.map(c => [c.group, c.turn]),
  sizes.flatMap((n, i) => Array.from({ length: n }, (_, j) => [i + 1, j + 1])));

export const batch = [false, true].flatMap(reverse => cases.map(({ group, turn, body, id }) => {
  const { input, question } = b45Question(body, reverse);
  const menu = b45Choices(body);
  if (reverse) menu.reverse();
  assert.ok(menu.some(c => c.id === id), "Missing gold candidate at " + group + "." + turn);
  assert.equal(new Set(menu.map(c => c.id)).size, menu.length);
  assert.deepEqual(question.choices.map(c => c.description), menu.map(c => c.description));
  const labels = question.choices.map(c => c.value);
  assert.equal(new Set(labels).size, labels.length);
  const request = decisionBody(input, [question]);
  assert.equal(JSON.parse(request).model, "gpt-6-luna");
  assert.ok(menu.length <= directLimits.choices && Buffer.byteLength(request) <= directLimits.bytes);
  return { group, turn, reverse, body, expected: id, menu, labels, request, hash: sha(request) };
}));
export const requests = batch.map(p => p.request).join("\n") + "\n";
const n = cases.length;
for (let i = 0; i < n; i++) {
  assert.deepEqual(batch[i].labels, batch[i + n].labels);
  assert.deepEqual(batch[i].menu, batch[i + n].menu.toReversed());
}
assert.equal(new Set(batch.map(p => p.hash)).size, batch.length);

// Keep the server's request builder and answer validation on the trial path.
export async function submit(p, decide) {
  const start = performance.now();
  const { id } = await chooseB45(p.body, async (input, questions) => {
    assert.equal(decisionBody(input, questions), p.request);
    return decide(input, questions);
  }, p.reverse);
  return { hash: p.hash, id, ms: Math.round(performance.now() - start) };
}

const asks = id => id.startsWith("ask:");
// Count exact sequences only. A button replaces a typed reply only when the
// preceding question was correctly asked. This is a counterfactual, not UI data.
function sequences(rows) {
  return sizes.map((_, i) => {
    const turns = rows.filter(r => r.group === i + 1);
    const mismatch = buttons => turns.find((r, j) => {
      if (r.correct) return false;
      if (!buttons || !r.body.pending) return true;
      const prompt = turns[j - 1];
      return !prompt?.correct || prompt.selected !== r.body.pending ||
        !["ask:north/show:04", "ask:age/age:2"].includes(r.body.pending + "/" + r.expected);
    })?.turn ?? null;
    return { group: i + 1, firstTextError: mismatch(false), firstErrorAssumingButtons: mismatch(true) };
  });
}

function stats(rows) {
  const count = f => rows.filter(f).length;
  const times = rows.map(r => r.ms).sort((a, b) => a - b);
  const pct = p => times[Math.ceil(p * times.length) - 1];
  return {
    correct: count(r => r.correct), total: rows.length, sequences: sequences(rows),
    first: count(r => r.turn === 1 && r.correct),
    operations: count(r => !asks(r.expected) && r.correct),
    clarifications: count(r => asks(r.expected) && r.correct),
    unnecessary: count(r => !asks(r.expected) && (asks(r.selected) || r.selected === "none")),
    missed: count(r => asks(r.expected) && !asks(r.selected) && r.selected !== "none"),
    p50ms: pct(.5), p95ms: pct(.95),
  };
}

export function evaluate(records) {
  assert.equal(records.length, batch.length);
  const rows = batch.map(({ hash, group, turn, reverse, body, expected, menu }, i) => {
    const r = records[i];
    assert.ok(r.hash === hash && menu.some(c => c.id === r.id) && Number.isSafeInteger(r.ms) && r.ms >= 0,
      "Invalid prediction at position " + (i + 1));
    // Export only fixture content, validated menu IDs and integer times.
    return { group, turn, reverse, body, expected, selected: r.id, ms: r.ms };
  });
  const local = ".artifacts/stickler-venv/bin/python";
  const python = process.env.STICKLER_PYTHON || (existsSync(local) ? local : "python3");
  const { stickler, matches } = JSON.parse(execFileSync(python,
    ["-B", "tools/b45/compare.py"], { encoding: "utf8", input: JSON.stringify(rows.map(r => [r.expected, r.selected])) }));
  assert.equal(stickler, "1.1.0");
  assert.deepEqual(matches, rows.map(r => r.selected === r.expected));
  rows.forEach((r, i) => r.correct = matches[i]);
  const normal = rows.slice(0, n), reversed = rows.slice(n);
  const scores = {
    stickler, normal: stats(normal), reversed: stats(reversed),
    changed: normal.filter((r, i) => r.selected !== reversed[i].selected).length,
    bothCorrect: normal.filter((r, i) => r.correct && reversed[i].correct).length,
  };
  return { rows, scores };
}

export function archive({ rows, scores }) {
  const scenarios = [["通常", scores.normal], ["逆", scores.reversed]];
  const summary = [
    "# 勘ぶり。B-4 と B-5 の共通操作判定", "",
    "合成7対話・30発話。各発話の直前に想定した履歴を固定し、通常順と候補を逆順にして記号を振り直した順で各1回採点。",
    "両UIで判定を共有する。確認の次は文字で回答。B-5 の選択ボタンを押した後の成功率や、実際の画面遷移はこの試験では測らない。", "",
    "| 順 | 操作ID一致 /30 | 初回 /7 | 操作 /28 | 確認先 /2 | 不要な確認 /28 | 確認漏れ /2 | 中央値 / 95%点 (ms) |",
    "|---|---:|---:|---:|---:|---:|---:|---:|",
    ...scenarios.map(([order, s]) =>
      "| " + [order, s.correct, s.first, s.operations, s.clarifications, s.unnecessary, s.missed,
        s.p50ms + " / " + s.p95ms].join(" | ") + " |"),
    "", "順序間で判定が変化 " + scores.changed + "/30、両方正解 " + scores.bothCorrect + "/30。",
    "", "## 会話ごとの最初の不一致", "",
    "数字は初めて失敗した発話の番号。○ は全判定が一致。ボタン欄は対話4・5で正しく確認した直後に利用者が正解を選ぶと仮定し、その1発話だけを置き換えた試算。確認そのものの失敗は残す。", "",
    "| 順 | 確認への回答 | " + sizes.map((_, i) => "対話" + (i + 1)).join(" | ") + " | 全一致 |",
    "|---|---|" + "---:|".repeat(sizes.length + 1),
    ...scenarios.flatMap(([order, s]) => [["文章", "firstTextError"], ["ボタン（仮定）", "firstErrorAssumingButtons"]]
      .map(([label, field]) => {
        const errors = s.sequences.map(seq => seq[field]);
        return "| " + [order, label, ...errors.map(error => error ?? "○"), errors.filter(x => x == null).length + "/7"].join(" | ") + " |";
      })), "",
    "Stickler " + scores.stickler + " で操作IDを完全一致判定。ask: 系のIDと none を確認として数え、確認先の正解には指定の ask: ID が必要。",
    "所要時間は各回の Secrets Manager 読み出し、Decisions（gpt-6-luna）への通信と回答の検証を含む。", "",
  ].join("\n");
  const zip = zipSync({
    "summary.md": strToU8(summary),
    "scores.json": strToU8(JSON.stringify(scores, null, 2) + "\n"),
    "cases.jsonl": strToU8(lines(rows)),
  });
  return { summary, zip };
}
