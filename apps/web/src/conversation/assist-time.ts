import { firstObservationHour, readTime } from "../../../../src/conversation/time.js";

export function timePresets(date: string) {
  const first = firstObservationHour(date);
  return [
    { name:"終日", from:first, to:23 },
    { name:"朝", from:6, to:9 },
    { name:"通勤", from:7, to:9 },
    { name:"午前", from:first, to:11 },
    { name:"昼", from:11, to:13 },
    { name:"午後", from:12, to:23 },
    { name:"夕方", from:16, to:18 },
    { name:"夜", from:19, to:23 },
  ];
}

// Only the editable map filter uses these defaults. Keep dialogue clarification unchanged.
export function assistTime(text: string, date: string, hour: number) {
  const q = text.replace(/何時(?:頃|ごろ)/g, "何時");
  const parsed = readTime(q,hour,undefined,firstObservationHour(date));
  if (parsed.kind !== "ask" && parsed.kind !== "inherit") return { parsed };
  // Never override a clock, a partial interval, or two competing time expressions.
  const terms = q.match(/(?:朝の?)?通勤(?:時間帯?)?|夕方|朝|昼|午前|午後|夜/g) ?? [];
  if (terms.length !== 1 || /[\d〇一二三四五六七八九十]時|\d[:：]|早朝|深夜|過ぎ|すぎ|直前|以降|以前|前後|昼前|昼間|夕方前|(?:朝|昼|夕方|通勤時間帯)(?:頃|ごろ)?(?:から|まで|[〜~])/.test(q))
    return { parsed };
  const name = terms[0].includes("通勤") ? "通勤" : terms[0];
  const preset = timePresets(date).find(t => t.name === name && ["朝","通勤","昼","夕方"].includes(name));
  return preset ? { parsed: { kind:"range" as const, from:preset.from, to:preset.to }, preset } : { parsed };
}
