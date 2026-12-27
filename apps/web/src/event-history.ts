import { shiftDate } from "../../../src/conversation/calendar.js";

// Published schedules from docs/map-prototype.html#calendar-events, not attendance records.
// Keep each official source with its edition. Split recurring markets into separate visits.
export type Edition = { name:string; label:string; dates:string[]; source:string };
export const editions: Edition[] = [
  { name:"第72回全日本チンドンコンクール", label:"チンドン", dates:["2026-04-03", "2026-04-04", "2026-04-05"],
    source:"https://www.city.toyama.lg.jp/bunka/b_event/1012450.html" },
  { name:"環水花火シンフォニー in スプリングナイト", label:"環水花火", dates:["2026-04-11", "2026-04-12"],
    source:"https://www.takaoka.or.jp/event/detail_4299.html" },
  { name:"花と緑のフェスティバル", label:"花と緑", dates:["2026-05-16", "2026-05-17"],
    source:"https://www.city.toyama.lg.jp/bunka/b_event/1018822.html" },
  { name:"BOOK DAY とやま 2026", label:"本の市", dates:["2026-05-23", "2026-05-24"],
    source:"https://www.toyamashi-kankoukyoukai.jp/event/bookdaytoyama2026/" },
  { name:"山王まつり（日枝神社春季例大祭）", label:"山王祭", dates:["2026-05-31", "2026-06-01", "2026-06-02"],
    source:"https://www.toyamashi-kankoukyoukai.jp/event/sannoumatsuri/" },
  { name:"超絶！ザ・スゴ技ショー VOL80", label:"スゴ技", dates:["2026-06-13"],
    source:"https://www.siminplaza.co.jp/?tid=105980" },
  { name:"トヤマチ夏祭り＆KNBサマーフェスティバル2026", label:"夏祭り", dates:["2026-07-12"],
    source:"https://toyamachimirai.com/event_post/%E3%83%88%E3%83%A4%E3%83%9E%E3%83%81%E5%A4%8F%E7%A5%AD%E3%82%8A%EF%BC%86knb%E3%82%B5%E3%83%9E%E3%83%BC%E3%83%95%E3%82%A7%E3%82%B9%E3%83%86%E3%82%A3%E3%83%90%E3%83%AB2026/" },
  { name:"流域ぷらっとフォーラム2026", label:"流域祭", dates:["2026-07-18"],
    source:"https://tohokatsu.city.toyama.lg.jp/topics/event/%E6%B5%81%E5%9F%9F%E3%81%B7%E3%82%89%E3%81%A3%E3%81%A8%E3%83%95%E3%82%A9%E3%83%BC%E3%83%A9%E3%83%A0%EF%BC%92%EF%BC%90%EF%BC%92%EF%BC%96%E3%80%802026-7-18-%E9%96%8B%E5%82%AC/" },
  { name:"城彩 2DAYS EVENT", label:"城彩", dates:["2026-08-01", "2026-08-02"],
    source:"https://jousai.jp/" },
  { name:"BLACK SAMURAI 富山 Homecoming Night Festival", label:"BS富山", dates:["2026-08-22"],
    source:"https://www.kansui-park.jp/events/events-1341/" },
  { name:"MACHIMEGURI 6（まちめぐり シックス）", label:"まち巡", dates:["2026-09-20"],
    source:"https://tohokatsu.city.toyama.lg.jp/topics/event/machimeguri-6%EF%BC%88%E3%81%BE%E3%81%A1%E3%82%81%E3%81%90%E3%82%8A-%E3%82%B7%E3%83%83%E3%82%AF%E3%82%B9%EF%BC%89%E3%80%802026-9-20%E9%96%8B%E5%82%AC/" },
  { name:"第66回富山まつり", label:"富山祭", dates:["2026-09-26", "2026-09-27"],
    source:"https://www.city.toyama.lg.jp/bunka/b_event/1017665.html" },
  { name:"富山デザインフェア2026", label:"デザイン", dates:["2026-10-02", "2026-10-03", "2026-10-04"],
    source:"https://www.city.toyama.lg.jp/business/shokogyo/1010601/1005740.html" },
  { name:"TOYAMA GROOVE PARK 2026", label:"グルーヴ", dates:["2026-10-03"],
    source:"https://www.hokuriku.ccbc.co.jp/?p=7524" },
  { name:"富山マラソン2026（前日受付・EXPO）", label:"マラソン", dates:["2026-10-31"],
    source:"https://www.toyamamarathon.com/news/convention/runner-1031/" },
  { name:"富山マラソン2026", label:"マラソン", dates:["2026-11-01"],
    source:"https://www.toyamamarathon.com/about/" },
  { name:"富山まちなか学生EXPO2026", label:"学生祭", dates:["2026-11-21", "2026-11-22"],
    source:"https://ikoikosogawa.com/mc-events/%E5%AF%8C%E5%B1%B1%E3%81%BE%E3%81%A1%E3%81%AA%E3%81%8B%E5%AD%A6%E7%94%9Fexpo2026/" },
  { name:"ゼロニイ クリスマスマーケット 2026", label:"Xmas", dates:["2026-12-05"],
    source:"https://www.toyamashi-kankoukyoukai.jp/event/12-5%E5%9C%9F-%E3%82%BC%E3%83%AD%E3%83%8B%E3%82%A4-%E3%82%AF%E3%83%AA%E3%82%B9%E3%83%9E%E3%82%B9%E3%83%9E%E3%83%BC%E3%82%B1%E3%83%83%E3%83%88/" },
  ...["2026-03-22", "2026-04-26", "2026-04-29", "2026-05-31", "2026-06-28", "2026-07-18", "2026-07-26", "2026-08-22", "2026-09-27", "2026-10-25", "2026-11-29"].map(date=>({
    name:"とやま＊まちなかマーケット 越中大手市場", label:"大手市場", dates:[date], source:"https://www.ooteichiba.com/",
  })),
  { name:"山王まつり（日枝神社春季例大祭）", label:"山王祭", dates:["2025-05-31","2025-06-01","2025-06-02"],
    source:"https://www.toyamashi-kankoukyoukai.jp/event/sannoumatsuri/" },
  { name:"BuriKaigi 2027", label:"ぶり会議", dates:["2027-01-08","2027-01-09"], source:"https://burikaigi.dev/" },
];

export function previousWeek(event: Edition) {
  return event.dates.map(date => shiftDate(date,-7));
}

export function eventSelection(days: string[], name?:string) {
  for (const event of editions) {
    if (name && event.name!==name) continue;
    const comparison = days.length === event.dates.length * 2;
    const expected = comparison ? [...previousWeek(event),...event.dates] : event.dates;
    if (days.length === expected.length && expected.every((d,i)=>days[i]===d)) return {event,comparison};
  }
}

export function namedEvents(text: string, today:string) {
  const query = text.replace(/山王(?:祭り?|マツリ|さん)|さんのうまつり/g,"山王まつり")
    .replace(/ぶり会議/gi,"BuriKaigi").toLowerCase();
  const matches = editions.filter(e => {
    const name = e.name.normalize("NFKC").replace(/^第\d+回/,"").split("(")[0].replace(/ *2026$| *2027$/,"");
    return (query.includes(name.toLowerCase()) || (["山王祭","チンドン","環水花火","スゴ技","富山祭","大手市場"].includes(e.label) && query.includes(e.label.toLowerCase()))) && (!e.name.includes("前日受付") || /受付|expo/.test(query));
  });
  const year = query.match(/(20\d{2})(?:年|(?=\D|$))/)?.[1] ??
    (/去年|昨年|今年|来年/.test(query) ? String(+today.slice(0,4)+(/去年|昨年/.test(query)?-1:/来年/.test(query)?1:0)) : undefined);
  return { matches, candidates: matches.filter(e => (!year || e.dates[0].startsWith(year)) &&
    (!/受付|expo/.test(query) || !e.name.includes("富山マラソン") || e.name.includes("前日受付"))) };
}
