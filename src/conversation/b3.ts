import { z } from "zod";
import { ageLabels } from "../passages/attributes.js";
import { shiftDate } from "./calendar.js";
import type { createDirectDecider } from "./models.js";

// Camera IDs in order. The central north exit uses the label from the B-3 experiment.
const sites = [
  "親水広場", "アーバンプレイス", "北口・西", "富山駅北口", "北口・東", "駅構内・南",
  "南北自由通路", "地下道南口", "マルート前", "南口ロータリー", "マリエ富山", "CICビル",
  "パティオさくら", "市民プラザ", "NPC駐車場", "ユウタウン", "総曲輪フェリオ", "エルサカエ",
  "SOGAWA BASE", "中央通り", "北陸銀行", "旧P.O.BOX", "マツイ電器", "旧メンズトゥモロー",
  "インフェイズ", "千石町通り", "ミニ工房",
];
const attributes = [...ageLabels, "男性", "女性"];
const observation = z.strictObject({
  places: z.array(z.string().regex(/^(?:0[1-9]|1[0-9]|2[0-7])$/)).min(1).max(2)
    .refine(ids => new Set(ids).size === ids.length),
  date: z.iso.date().refine(date => date.startsWith("20")),
  hour: z.int().min(0).max(23),
  age: z.int().min(0).max(9).nullable(),
});

export const b3Request = z.strictObject({
  b3: z.literal(true),
  phase: z.literal("submit"),
  text: z.string().min(1).max(160).refine(text => text.trim().length > 0 && !/[\p{Cc}<>]/u.test(text)),
  history: z.array(observation).min(1).max(8),
});
export type B3Request = z.infer<typeof b3Request>;
type Observation = z.infer<typeof observation>;

function site(row: Observation) {
  return row.places.map(id => sites[Number(id) - 1]).join("と");
}

function dateLabel(history: Observation[]) {
  const year = history.at(-1)!.date.slice(0, 4);
  const showYear = history.some(row => !row.date.startsWith(year)) || history.at(-1)!.date.endsWith("-01-01");
  return (date: string) => {
    const [y, m, d] = date.split("-").map(Number);
    return (showYear ? y + "年" : "") + m + "月" + d + "日";
  };
}

// The caller supplies only committed observations since the last manual change.
export function b3Choices(history: B3Request["history"]) {
  const now = history.at(-1)!;
  const day = dateLabel(history);
  const choices = new Map<string, string>();
  const pair = now.places.length === 2;
  const dates = (date: string) => choices.set("date:" + date, site(now) + "の" + day(date) + "と" + day(now.date) + "を比較");
  if (pair) {
    choices.set("keep", site(now) + "の比較を続ける");
  } else {
    choices.set("keep", site(now) + "の通過数を表示");
    for (const past of history.slice(0, -1).reverse()) {
      if (past.places.length !== 1 || past.age !== now.age) break;
      const place = past.places[0] !== now.places[0];
      const date = past.date !== now.date;
      const hour = past.hour !== now.hour;
      if (Number(place) + Number(date) + Number(hour) !== 1) continue;
      if (place) choices.set("place:" + past.places[0], site(past) + "と" + site(now) + "を比較");
      if (date) dates(past.date);
      if (hour) choices.set("hour:" + past.hour, past.hour + "時と" + now.hour + "時を比較");
    }
  }
  if (now.date !== "2000-01-01") {
    choices.set("previous", pair ? "両地点を前日に切り替えて比較" : "前日の通過数を表示");
    if (!pair) dates(shiftDate(now.date, -1));
  }
  if (pair && now.age !== 3) choices.set("age:30", "両地点を30代に絞って比較");
  choices.set("none", "候補なし・対象不明のため確認");
  return Array.from(choices, ([id, description]) => ({ id, description }));
}

export async function chooseB3(body: B3Request, decide: ReturnType<typeof createDirectDecider>) {
  const { history, text } = b3Request.parse(body);
  const day = dateLabel(history);
  const input = {
    history: history.map(row => site(row) + " " + day(row.date) + row.hour + "時" +
      (row.age === null ? "" : " " + attributes[row.age])),
    text,
  };
  const choices = b3Choices(history);
  const question = {
    name: "action", type: "choice",
    instructions: "富山の人通り。履歴は古い順で末尾が現在。質問に合う操作を1つ選ぶ。対応できない場合は候補なし。",
    choices: choices.map(({ description }, i) => ({ value: String.fromCharCode(65 + i), description })),
  };
  const result = await decide(input, [question]);
  const index = question.choices.findIndex(option => option.value === result.action?.choice);
  if (index < 0) throw new Error("Invalid B-3 choice");
  return { id: choices[index].id };
}
