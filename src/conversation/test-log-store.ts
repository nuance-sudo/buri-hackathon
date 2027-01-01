import { createHash, randomBytes } from "node:crypto";
import { TransactWriteItemsCommand, type DynamoDBClient, type Update } from "@aws-sdk/client-dynamodb";
import { testDurationMs, testLogRequest, type TestLogLimitReason } from "./test-log.js";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const num = (n: number) => ({ N: String(n) });

// Start writes the daily table, member counter and session in that order.
function limitReason(err: Error): TestLogLimitReason | undefined {
  if (!("CancellationReasons" in err) || !Array.isArray(err.CancellationReasons)) return;
  if (err.CancellationReasons[0]?.Code === "ConditionalCheckFailed") return "global_daily_limit";
  if (err.CancellationReasons[1]?.Code === "ConditionalCheckFailed") return "user_daily_limit";
}

// Use only UpdateItem permissions on the existing daily table. A committed
// sequence number always has a corresponding event, even on disconnect.
export async function saveTestLog(store: DynamoDBClient, table: string, sub: string, body: unknown,
  signal?: AbortSignal, now = Date.now()) {
  const input = testLogRequest.safeParse(body);
  if (!input.success) return { statusCode: 400 };
  const data = input.data;
  const { id, startedAt } = data.action === "start"
    ? { id: randomBytes(6).toString("hex"), startedAt: now } : data;
  if (startedAt > now || (data.action !== "stop" && now >= startedAt + testDurationMs)) return { statusCode: 410 };
  const ttl = num(Math.floor(startedAt / 1000) + 7 * 86400);
  const key = "test-log#" + id;
  const base = (name: string) => ({ TableName: table, Key: { provider: { S: name } } });
  const owner = { S: hash(id + ":" + sub) };
  const updates: Update[] = [];
  if (data.action === "start") {
    const day = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
    updates.push({
      ...base("test-day#" + day),
      UpdateExpression: "SET #items = list_append(if_not_exists(#items, :empty), :item), expiresAt = :ttl",
      ConditionExpression: "attribute_not_exists(#items) OR size(#items) < :max",
      ExpressionAttributeNames: { "#items": "items" },
      ExpressionAttributeValues: { ":empty": { L: [] }, ":item": { L: [
        { M: { id: { S: id }, startedAt: num(startedAt) } },
      ] }, ":max": num(100), ":ttl": ttl },
    }, {
      ...base("test-start#" + day + "#" + hash(day + ":" + sub)),
      UpdateExpression: "SET expiresAt = :ttl ADD attempts :one",
      ConditionExpression: "attribute_not_exists(attempts) OR attempts < :max",
      ExpressionAttributeValues: { ":one": num(1), ":max": num(10), ":ttl": ttl },
    }, {
      ...base(key), ConditionExpression: "attribute_not_exists(provider)",
      UpdateExpression: "SET #owner = :user, startedAt = :start, expiresAt = :ttl, #n = :zero, #closed = :no",
      ExpressionAttributeNames: { "#owner": "owner", "#n": "count", "#closed": "closed" },
      ExpressionAttributeValues: { ":user": owner, ":start": num(startedAt), ":ttl": ttl, ":zero": num(0), ":no": { BOOL: false } },
    });
  } else {
    const guard = {
      ...base(key),
      ConditionExpression: "#owner = :user AND startedAt = :start AND #closed = :no",
      ExpressionAttributeNames: { "#owner": "owner", "#closed": "closed" },
      ExpressionAttributeValues: { ":user": owner, ":start": num(startedAt), ":no": { BOOL: false } },
    };
    if (data.action === "stop") {
      updates.push({ ...guard, UpdateExpression: "SET #closed = :yes",
        ExpressionAttributeValues: { ...guard.ExpressionAttributeValues, ":yes": { BOOL: true } } });
    } else {
      if (data.payload.kind === "mark" && data.payload.target !== data.seq - 1) return { statusCode: 400 };
      updates.push({
        ...guard, ConditionExpression: guard.ConditionExpression + " AND #n = :prev",
        UpdateExpression: "SET #n = :next",
        ExpressionAttributeNames: { ...guard.ExpressionAttributeNames, "#n": "count" },
        ExpressionAttributeValues: { ...guard.ExpressionAttributeValues, ":prev": num(data.seq - 1), ":next": num(data.seq) },
      }, {
        ...base(key + "#" + data.seq), ConditionExpression: "attribute_not_exists(provider)",
        UpdateExpression: "SET #payload = :payload, recordedAt = :now, expiresAt = :ttl",
        ExpressionAttributeNames: { "#payload": "payload" },
        ExpressionAttributeValues: { ":payload": { S: JSON.stringify(data.payload) }, ":now": num(now), ":ttl": ttl },
      });
    }
  }
  try {
    await store.send(new TransactWriteItemsCommand({ TransactItems: updates.map(Update => ({ Update })) }), { abortSignal: signal });
    return { statusCode: 200, id, startedAt };
  } catch (err) {
    if (!(err instanceof Error) || err.name !== "TransactionCanceledException") return { statusCode: 503 };
    const reason = data.action === "start" ? limitReason(err) : undefined;
    return reason ? { statusCode: 409, reason } : { statusCode: 409 };
  }
}
