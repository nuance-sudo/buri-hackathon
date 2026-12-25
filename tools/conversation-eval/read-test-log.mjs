import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const usage = "node tools/conversation-eval/read-test-log.mjs <12桁の小文字16進数 | --day YYYY-MM-DD> --profile <name>";

function number(attribute) {
  const value = attribute?.N;
  if (typeof value !== "string" || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new Error("Invalid number");
  return Number(value);
}

const dayMs = 86_400_000;
const jstOffset = 9 * 3_600_000;
const validId = id => typeof id === "string" && /^[0-9a-f]{12}$/.test(id);
const validProfile = profile => typeof profile === "string" && /^[\w.@+-]+$/.test(profile) && !profile.startsWith("-");
const key = value => ({ provider: { S: value } });

function dayStart(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(usage);
  const start = Date.parse(day + "T00:00:00+09:00");
  if (!Number.isFinite(start) || new Date(start + jstOffset).toISOString().slice(0, 10) !== day)
    throw new Error(usage);
  return start;
}

function counterTable(profile, run) {
  if (!validProfile(profile)) throw new Error(usage);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("AWS_")));
  const aws = (...args) => JSON.parse(run("aws", [...args, "--profile", profile, "--region", "ap-northeast-1",
    "--no-cli-pager", "--output", "json"], { env, encoding: "utf8", stdio: "pipe", maxBuffer: 4 * 1024 * 1024 }) || "{}");
  const stack = aws("cloudformation", "describe-stacks", "--stack-name", "ToyamaPulseEventConversationWeb");
  const table = stack.Stacks[0].Outputs.find(o => o.OutputKey === "CounterTable")?.OutputValue;
  if (!table || !/^[\w.-]{3,255}$/.test(table)) throw new Error("Invalid table");

  return { aws, table };
}

export function listTestLogs(day, profile, run = execFileSync) {
  const start = dayStart(day);
  if (!validProfile(profile)) throw new Error(usage);
  if (start > Date.now() || start + 8 * dayMs <= Date.now()) return [];
  const { aws, table } = counterTable(profile, run);
  const prefix = "test-day#" + day;
  const { Item: daily } = aws("dynamodb", "get-item", "--table-name", table, "--consistent-read",
    "--key", JSON.stringify(key(prefix)), "--projection-expression", "#p, #items",
    "--expression-attribute-names", '{"#p":"provider","#items":"items"}');
  if (daily === undefined) return [];
  const items = daily.items?.L;
  if (daily.provider?.S !== prefix || !Array.isArray(items) || items.length > 100)
    throw new Error("Invalid day");
  const now = Date.now();
  const rows = items.map(({ M }) => {
    const id = M.id?.S;
    const startedAt = number(M.startedAt);
    if (!validId(id) || startedAt < start || startedAt >= start + dayMs || startedAt > now)
      throw new Error("Invalid session");
    const startedJst = new Date(startedAt + jstOffset).toISOString().replace("Z", "+09:00");
    return { id, startedAt, startedJst };
  });
  return rows.filter(row => row.startedAt + 7 * dayMs > now).sort((a, b) => a.startedAt - b.startedAt);
}

export function readTestLog(id, profile, run = execFileSync) {
  if (!validId(id)) throw new Error(usage);
  const { aws, table } = counterTable(profile, run);
  const prefix = "test-log#" + id;
  const { Item: meta } = aws("dynamodb", "get-item", "--table-name", table, "--consistent-read",
    "--key", JSON.stringify(key(prefix)), "--projection-expression", "#p, expiresAt, #c, startedAt, closed",
    "--expression-attribute-names", '{"#p":"provider","#c":"count"}');
  const expiry = number(meta?.expiresAt);
  if (meta.provider?.S !== prefix || expiry <= Date.now() / 1000) throw new Error("Missing or expired session");
  const count = number(meta.count);
  if (count > 100 || !number(meta.startedAt) || typeof meta.closed?.BOOL !== "boolean")
    throw new Error("Invalid session");
  if (!count) return [];

  const keys = Array.from({ length: count }, (_, i) => key(prefix + "#" + (i + 1)));
  const request = { [table]: { Keys: keys, ConsistentRead: true, ProjectionExpression: "#p, expiresAt, recordedAt, payload",
    ExpressionAttributeNames: { "#p": "provider" } } };
  const batch = aws("dynamodb", "batch-get-item", "--request-items", JSON.stringify(request));
  const items = batch.Responses[table];
  if (Object.keys(batch.UnprocessedKeys ?? {}).length || items.length !== count) throw new Error("Incomplete batch");
  const byKey = new Map(items.map(item => [item.provider.S, item]));
  const rows = keys.map(({ provider }, i) => {
    const item = byKey.get(provider.S);
    const recordedAt = number(item?.recordedAt);
    if (number(item.expiresAt) !== expiry || !recordedAt) throw new Error("Invalid record");
    const payload = JSON.parse(item.payload.S, (name, value) => name === "owner" ? undefined : value);
    if (!payload || typeof payload.kind !== "string") throw new Error("Invalid payload");
    return { seq: i + 1, recordedAt, payload };
  });
  if (expiry <= Date.now() / 1000) throw new Error("Expired during read");
  return rows;
}

export function main(args, run = execFileSync) {
  const byDay = args[0] === "--day";
  const [value, flag, profile] = byDay ? args.slice(1) : args;
  if (args.length !== (byDay ? 4 : 3) || flag !== "--profile" || !validProfile(profile)) {
    console.error(usage);
    return 1;
  }
  try {
    const rows = byDay ? listTestLogs(value, profile, run) : readTestLog(value, profile, run);
    for (const row of rows) console.log(JSON.stringify(row));
    if (!rows.length) console.error(byDay ? "閲覧できるテスト記録は0件です。" : "保存済みの操作は0件です。");
    return 0;
  } catch (error) {
    console.error(error.message === usage ? usage : "テスト記録を取得できません。番号、日付、閲覧期限、AWSの認証と権限を確認してください。");
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = main(process.argv.slice(2));
