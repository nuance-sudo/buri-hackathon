import { z } from "zod";
import { ageLabels } from "../passages/attributes.js";
import { b3Sites } from "./b3.js";
import { shiftDate } from "./calendar.js";
import type { Decide } from "./dispatch.js";
import { decisionBody, directLimits } from "./direct/request-size.mjs";
import { aliases } from "./place-aliases.js";
import { firstObservationHour, readTime } from "./time.js";

const date = z.iso.date().refine(value => value.startsWith("20"));
const hour = z.int().min(0).max(23);
const row = z.strictObject({
  places: z.array(z.string().regex(/^(?:0[1-9]|1[0-9]|2[0-7])$/)).max(2)
    .refine(ids => new Set(ids).size === ids.length),
  date, hour, age: z.int().min(0).max(9).nullable(), forecast: z.boolean().optional(),
  compareDate: date.optional(), compareHour: hour.optional(),
}).refine(p => {
  if (p.forecast && p.age !== null) return false;
  if (p.compareDate == null && p.compareHour == null) return true;
  if (p.forecast || p.places.length !== 1) return false;
  return p.compareDate != null ? p.compareDate !== p.date && p.compareHour == null : p.compareHour !== p.hour;
});

export const b45Request = z.strictObject({
  b45: z.literal(true), phase: z.literal("submit"), today: date,
  text: z.string().min(1).max(600).refine(s => !!s.trim() && !/[\p{Cc}<>]/u.test(s)),
  pending: z.enum(["ask:north", "ask:age", "ask:partner", "ask:place"]).optional(),
  history: z.array(row).min(1).max(8).refine(rows => rows.length === 1 || rows.every(p => p.places.length)),
});
export type B45Request = z.infer<typeof b45Request>;
type State = B45Request["history"][number];
type Choice = { id: string; description: string };

const attributes = [...ageLabels, "男性", "女性"];
const sites = b3Sites.map((label, i) => ({
  id: String(i + 1).padStart(2, "0"), label: i === 3 ? "富山駅北口（中央）" : label,
}));
const name = (id: string) => sites[Number(id) - 1].label;

// Surface names only add possible operands. They never select the operation,
// remove the other candidates or skip a model call.
const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s・]/g, "");
// Do not default the entire station to Maroot. Match 北口 by its suffix so
// 富山駅北口の東 still resolves to the more specific east exit.
const names = b3Sites.flatMap((label, i) => [label, ...aliases[i].split("|")]
  .filter(word => !["富山駅", "駅前", "富山駅北口"].includes(word))
  .map(word => ({ token: normalize(word), id: sites[i].id })))
  .sort((a, b) => b.token.length - a.token.length);
function mentions(text: string) {
  const q = normalize(text);
  const matches = new Set<string>();
  for (let at = 0; at < q.length;) {
    const match = names.find(({ token }) => q.startsWith(token, at));
    if (match) matches.add(match.id);
    at += match?.token.length ?? 1;
  }
  return [...matches];
}

function label(p: State) {
  const date = p.compareDate ? p.compareDate + "と" + p.date + "を比較" : p.date;
  const hour = p.compareHour != null ? p.compareHour + "時と" + p.hour + "時を比較" : p.hour + "時";
  return [p.places.map(name).join("と") || "地点未指定", date, hour,
    p.age == null ? "全体" : attributes[p.age], p.forecast ? "予測" : "実測"].join(" ");
}

export function b45Choices(body: B45Request): Choice[] {
  const { history, text } = body;
  const now = history.at(-1)!;
  const focus = now.places.at(-1);
  const single = now.places.length === 1;
  const choices = new Map<string, string>();
  const add = (id: string, description: string) => choices.set(id, description);
  const pair = (a: string, b: string) => {
    if (a !== b && !choices.has("pair:" + b + ":" + a))
      add("pair:" + a + ":" + b, name(a) + "と" + name(b) + "の2地点を比較");
  };
  const named = mentions(text);
  const operands = new Set([...history.flatMap(p => p.places), ...named]);
  const north = ["03", "04", "05"];
  const includeNorth = body.pending === "ask:north" || named.some(id => north.includes(id));
  const visible = sites.filter(({ id }) => operands.has(id) || (includeNorth && north.includes(id)));
  if (named.length === 2) pair(named[0], named[1]);
  if (focus) {
    add("keep", "現在の条件と比較対象のまま通過数を表示");
    // The last place is the focus. A correction can replace either partner.
    for (const id of operands) {
      if (now.places.includes(id)) continue;
      pair(id, focus);
      if (!single) pair(now.places[0], id);
    }
    if (now.date !== "2000-01-01")
      add("previous", "現在の地点と時刻を保ち、表示日の前日に切り替える。日付比較は終了");
    add("today", "現在の地点と時刻で今日だけを表示。実測がなければ予測");
    if (!now.forecast) {
      for (const [i, value] of attributes.entries()) add("age:" + i, "地点や比較を維持し、" + value + "だけに絞る");
      add("age:all", "年代・性別の指定だけを解除");
      add("ask:age", "年齢の範囲が曖昧。利用者に年代を選んでもらう");
      if (single) {
        const dates = (d: string) => add("date:" + d, name(focus) + "で" + d + "と" + now.date + "を比較");
        if (now.date !== "2000-01-01") dates(shiftDate(now.date, -1));
        for (const p of history) {
          if (p.forecast || p.age !== now.age || p.places.length !== 1 || p.places[0] !== focus) continue;
          if (p.date !== now.date && p.hour === now.hour) dates(p.date);
          if (p.date === now.date && p.hour !== now.hour)
            add("hour:" + p.hour, name(focus) + "で" + p.hour + "時と" + now.hour + "時を比較");
        }
        if (now.compareDate || now.compareHour != null)
          for (const { id, label } of visible) if (id !== focus)
            add("repeat:" + id, label + "で同じ" + (now.compareDate ? "2日間" : "2時刻") + "の比較を繰り返す");
      }
    }
    const time = readTime(text, now.hour, undefined, firstObservationHour(now.date));
    if (time.kind === "hour" && time.hour !== now.hour) {
      add("time:" + time.hour, "現在の地点を保ち" + time.hour + "時に切り替える");
      if (single && !now.forecast) add("hour:" + time.hour, name(focus) + "で" + time.hour + "時と" + now.hour + "時を比較");
    }
    add("ask:partner", "どの地点と比べるか不明。比較相手を確認");
  }
  for (const { id, label } of visible) add("show:" + id, label + "の通過数を単独表示。比較は終了");
  add("ask:north", "駅の北側など範囲が曖昧。北口の西・中央・東から確認");
  add("ask:place", "地点未指定、または観測地点を特定できないので確認");
  add("reason", "直前の結果や差が生じた理由を分析");
  add("event", "周辺の催しやイベントの有無・影響に関する質問");
  add("standard", "他の明示的な操作、集計や複数の条件指定を既存の地図処理に渡す");
  add("none", "対応できない、または候補にないため確認");
  return Array.from(choices, ([id, description]) => ({ id, description }));
}

function prepare(body: B45Request, reverse: boolean) {
  const request = b45Request.parse(body);
  const menu = b45Choices(request);
  if (reverse) menu.reverse();
  const pending = { "ask:north": "駅北口の西・中央・東を確認中", "ask:age": "対象の年代を確認中",
    "ask:partner": "比較する相手の地点を確認中", "ask:place": "表示する地点を確認中" };
  const input = { today: request.today, history: request.history.map(label), text: request.text,
    ...(request.pending && { pending: pending[request.pending] }) };
  const question = {
    name: "action", type: "choice",
    instructions: "富山市の人通り。history は古い順で末尾が現在。text は利用者の質問。全条件に合う操作を1つ選ぶ。" +
      "地点の訂正や同じ比較の依頼では比較を維持。2地点の最後が基準地点。前日への変更と前日との比較を区別。" +
      "「どちら」は履歴で対象が一意のときだけ比較。確認中の地点を日付比較に置き換えない。" +
      "曖昧な場所・年代・比較相手は確認。理由は分析へ。候補を部分一致で選ばない。",
    choices: menu.map(({ description }, i) => ({
      value: (i < 26 ? "" : String.fromCharCode(64 + Math.floor(i / 26))) + String.fromCharCode(65 + i % 26), description,
    })),
  };
  if (menu.length > directLimits.choices ||
      new TextEncoder().encode(decisionBody(input, [question])).length > directLimits.bytes)
    throw Error("B-4/B-5 request too large");
  return { input, question, menu };
}

export function b45Question(body: B45Request, reverse = false) {
  const { input, question } = prepare(body, reverse);
  return { input, question };
}

export async function chooseB45(body: B45Request, decide: Decide, reverse = false): Promise<{ id: string }> {
  const { input, question, menu } = prepare(body, reverse);
  const result = await decide(input, [question]);
  const index = question.choices.findIndex(c => c.value === result.action?.choice);
  if (index < 0) throw Error("Invalid B-4/B-5 choice");
  return { id: menu[index].id };
}
