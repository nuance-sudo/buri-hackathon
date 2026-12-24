// Work on normalized text. Blanking a withdrawn operand preserves the indices
// used to map the winning phrase back to the original UTF-16 evidence.
const number = "[\\d〇一二三四五六七八九十]+";
const clock = "(?:(?:午前|午後)?" + number + "時(?!間)台?|正午)";
const date = "(?:\\d{4}年)?" + number + "月" + number + "日";
const negative = "[、,]?(?:じゃなくて?|ではなくて?|でなくて?|をやめて|と言ったけど|ではありません[。]?希望は)";
const pause = "(?:かな|で(?:お願いします|どうかな)?|にし(?:て|ます)|にする|のままにしよう)?[。、,]+";
const correction = pause + "(?:あ[、,]?)?(?:訂正|いや|やっぱり|やはり|違った)[、,]?";
const withdraw = "(?:の話)?(?:は|を)?(?:取り消し|忘れて|間違い|やめとく|ではありません)";
const commit = "(?:で確定|で決定|を採用|が正しい|でお願いします)[。、,]+";

export function correctionFor(axis: string) {
  const value = "(?:" + axis + ")";
  const replace = new RegExp(value + "(?:" + negative + "|" + correction +
    ")(?:時間範囲はそのままで)?(?=" + value + ")", "g");
  const retain = new RegExp("(" + value + commit + ")" + value + withdraw, "g");
  return (q: string) => {
    if (/比較|比べ|差|対比|vs|から.+まで/.test(q)) return q;
    const blank = (s: string) => " ".repeat(s.length);
    return q.replace(replace, (match, start) =>
      /(?:と|から|〜|~|\d)$/.test(q.slice(0, start)) ? match : blank(match))
      .replace(retain, (match, kept) => kept + blank(match.slice(kept.length)));
  };
}

const corrections = [
  correctionFor(date + "の?" + clock), correctionFor(clock),
  correctionFor("\\d+代"), correctionFor("女性|男性"),
  correctionFor("実測|実績|予想|予測"), correctionFor("合計|平均|総数|累計|トータル"),
];
export function activeConditions(q: string) {
  const text = q.replace(/\d+代から(?=\d+代に(?:変更|切り替))/g, s => " ".repeat(s.length));
  return corrections.reduce((result, apply) => apply(result), text);
}
