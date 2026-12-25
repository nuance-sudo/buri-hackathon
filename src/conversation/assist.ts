import { z } from "zod";
import type { Decide } from "./dispatch.js";

// Shared with the map. Camera IDs are one-based; only the snapshot supplies values.
export const cameraNames = [
  "親水広場", "アーバンプレイス", "北口・西", "北口・中央", "北口・東", "駅構内・南",
  "南北自由通路", "地下道南口", "マルート前", "南口ロータリー", "マリエ富山", "CICビル",
  "パティオさくら", "市民プラザ", "NPC駐車場", "ユウタウン", "総曲輪フェリオ", "エルサカエ",
  "SOGAWA BASE", "中央通り", "北陸銀行", "旧P.O.BOX", "マツイ電器", "旧メンズトゥモロー",
  "インフェイズ", "千石町通り", "ミニ工房",
];
export const cardNames = {
  single: "地点の人通り", compare: "2地点の比較", peak: "混み合う時間", rank: "地点ランキング",
};
export type Card = keyof typeof cardNames;
export const assistRequest = z.strictObject({
  assist: z.literal(true), phase: z.literal("submit"),
  text: z.string().trim().min(1).max(160).regex(/^[^\p{Cc}<>]+$/u),
});
const id = z.string().regex(/^(0[1-9]|1[0-9]|2[0-7])$/);
export const suggestion = z.strictObject({
  card: z.enum(["single", "compare", "peak", "rank", "none"]),
  first: id.or(z.literal("none")), second: id.or(z.literal("none")),
});
export type Suggestion = z.infer<typeof suggestion>;

// A suggestion cannot specify numbers, dates, actions, or open-ended content.
export async function suggest(body: unknown, decide: Decide) {
  const { text } = assistRequest.parse(body);
  const none = { value: "none", description: "不明・指定なし" };
  const choices = [...cameraNames.map((name, i) => ({
    value: String(i + 1).padStart(2, "0"), description: (i < 13 ? "富山駅周辺 " : "総曲輪・西町 ") + name,
  })), none];
  const result = await decide({ text }, [
    { type: "choice", name: "card", instructions: "富山市の人通りを調べる入力に合う画面を選ぶ。",
      choices: [...Object.entries(cardNames).map(([value, description]) => ({ value, description })), none] },
    ...["first", "second"].map((name, i) => ({
      type: "choice", name, choices,
      instructions: "文中の" + (i + 1) + "番目の場所に近い観測地点。場所の記述がなければ none。",
    })),
  ]);
  return suggestion.parse({ card: result.card?.choice, first: result.first?.choice, second: result.second?.choice });
}
