import { z } from "zod";
import { assistRequest, cardNames } from "./assist.js";
import type { Decide } from "./dispatch.js";

const card = z.enum(["single", "compare", "peak", "rank", "none"]);
export const layoutRequest = z.strictObject({
  assistB: z.literal(true), phase: z.literal("submit"), text: assistRequest.shape.text,
  current: card, multiple: z.boolean(),
});
const field = z.enum(["hide", "show", "ask"]);
export const layoutReply = z.strictObject({
  card, readiness: z.enum(["ready", "partial", "select", "unsupported"]),
  showLocation: field, showCalendar: field, showTime: field, showAge: field,
  showGender: field, multiDay: z.enum(["yes", "no"]),
});
export type LayoutRequest = z.infer<typeof layoutRequest>;
export type Layout = z.infer<typeof layoutReply>;

const choice = (value: string, description: string) => ({ value, description });
const fields = [
  ["showLocation", "地点。北口や地域名だけなら ask。順位には不要"],
  ["showCalendar", "日付。相対日も含む。休日など日が決まらない場合は ask"],
  ["showTime", "時間。帰宅時など曖昧なら ask。最多時刻を探すだけなら不要"],
  ["showAge", "年代。若い人、学生などは ask。年代と性別の同時集計は不可"],
  ["showGender", "性別。年代と同時指定ならどちらかを選ぶ"],
];
export async function chooseLayout(body: unknown, decide: Decide): Promise<Layout> {
  const { text, current, multiple } = layoutRequest.parse(body);
  const questions = [
    { type:"choice", name:"card",
      instructions:"富山市の延べ通過数の画面。条件だけの変更は current を保つ。地点追加は比較。日別比較だけなら地点数を維持。地点未指定の条件は single。",
      choices:[...Object.entries(cardNames).map(([v,d]) => choice(v,d)),choice("none","対象外または目的が不明")] },
    { type:"choice", name:"readiness", instructions:"入力の完成度。current が none なら地点は未選択。",
      choices:[choice("ready","目的と指定条件が明確"),choice("partial","入力の途中"),
        choice("select","曖昧な指定、比較相手や条件の不足、意図の確認が必要"),
        choice("unsupported","延べ通過数では回答できない。売上・実人数・移動経路など")] },
    ...fields.map(([name,label]) => ({type:"choice", name, instructions:label,
      choices:[choice("hide","今回の入力にない"),choice("show","明示済み。修正用に表示"),choice("ask","選択を求める")]})),
    { type:"choice",name:"multiDay",instructions:"複数の実測日を並べるか。日付の変更がなければ multiple を維持。",
      choices:[choice("yes","複数日"),choice("no","単日")] },
  ];
  const answers = await decide({text,current,multiple}, questions);
  return layoutReply.parse(Object.fromEntries(questions.map(({name})=>[name,answers[name]?.choice])));
}
