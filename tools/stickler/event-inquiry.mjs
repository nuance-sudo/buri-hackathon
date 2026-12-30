// Offline event routing only. No Decisions calls or simulated model accuracy.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";

const [stage, baseline] = process.argv.slice(2);
if (!["calibration", "holdout", "challenge"].includes(stage) || process.argv.length > 4)
  throw Error("node tools/stickler/event-inquiry.mjs calibration|holdout|challenge [baseline-repo]");
const root = resolve(".artifacts/conversation");
mkdirSync(root, { recursive: true });
const out = mkdtempSync(root + "/event-" + stage + "-");
async function bundle(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, platform: "node",
    format: "esm", write: false, define: { "import.meta.env": "{}" } });
  return import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64"));
}
const data = await bundle("tools/conversation-eval/v3.ts");
data.validateV3();
// v3 labels describe the original task. Measure interception separately.
const cases = data.examples.filter(r => r.split === stage).map(({ id, text, intent }) => ({
  id, text, group: intent === "explain.result" ? "v3-explain" : "v3-general",
  allowed: intent === "explain.result" ? ["ordinary", "why"] : ["ordinary"],
}));
const probes = {
  search: ["今日なんかイベントある？", "今週末、総曲輪で何かある？", "ぶり会議の会場はどこ？",
    "白えび青空市はいつ？", "来週末の富山駅周辺の催しを教えて"],
  why: ["昨日なんでこんなに人多かったの？", "人通りが減った理由を知りたい",
    "この日だけ人が少ないのはなぜ？", "昨晩はどうして混んでた？", "総曲輪が賑わった要因は？"],
  ambiguous: ["昨日の総曲輪、何かあった？", "富山駅で何があったの？", "昨日なんかあった？",
    "土曜日に何かあったのかな", "マルート前の人通り、イベントの影響かな？"],
  ordinary: ["山王まつりのとき何人通った？", "前の週と比較して", "今日のイベントの来場者数は？",
    "夕方のマルート前と地下道南口、どっちが多い？", "明日の富山駅は何時がピーク？"],
};
// Separate exploratory questions fixed after calibration. Keep even the misses.
const challenge = {
  search: ["あした富山駅の近くでやるイベント知りたい", "白えび青空市、どこで開かれるの？",
    "日曜の総曲輪でなんかやってる？"],
  why: ["西町はどうして昨日の夕方だけ人通りが少なかったんだろう", "富山駅前で通行量が急増した理由って分かる？",
    "先週の土曜はなんであんなに混雑してたの"],
  ambiguous: ["おととい、グランドプラザで何かあったのかな？", "先週末の駅前の混雑ってイベントの影響？",
    "先週の金曜の夜、総曲輪で何かやってたのかな"],
  ordinary: ["今年の山王まつりの人通りを先週と比べて", "さっきのグラフ、午後だけに絞れる？",
    "来週の金曜、富山駅周辺の人出を予測して"],
};
if (stage !== "holdout") {
  let index = 0;
  for (const [route, questions] of Object.entries(stage === "challenge" ? challenge : probes))
    for (const text of questions) cases.push({ id: "probe-" + ++index, text, group: route, allowed: [route] });
}

// A nonempty synthetic feed exercises dynamic lookup separately from historical editions.
const rows = [{ item: { name: "第３回 白えび青空市２０２６（春季開催）", date: "2026-06-13" } }];
const arms = baseline ? { baseline, current: "." } : { current: "." };
const predictions = [];
for (const [arm, repo] of Object.entries(arms)) {
  const { eventIntent } = await bundle(resolve(repo, "apps/web/src/conversation/event-query.ts"));
  for (const { id, text } of cases) {
    const first = eventIntent(text, rows, "2026-06-13");
    predictions.push({ arm, id, first: first === undefined ? "ordinary" : first });
  }
}
writeFileSync(out + "/predictions.jsonl", predictions.map(r => JSON.stringify(r)).join("\n") + "\n");
const gold = cases.map(({ id, group, allowed }) => ({ id, group, allowed }));
execFileSync(process.env.STICKLER_PYTHON || "python3", ["tools/stickler/event_inquiry.py", out],
  { input: JSON.stringify({ stage, version: stage === "challenge" ? "challenge-1" : data.version, gold }), stdio: ["pipe", "inherit", "inherit"] });
