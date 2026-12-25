import { resolveContext } from "./dialogue-context.js";
// Local, read-only interpretation of a message. Previewing a route never commits map state.
import { asksUsual, compareUsual, usualMetric, weekday } from "../../../../src/conversation/usual.js";
import { attributeReset, clearsAttribute, firstObservationHour, readTime } from "../../../../src/conversation/time.js";
import { readTools, rangeMode } from "./read-tools.js";
import { recentWeekdays, resolveDate, shiftDate } from "../../../../src/conversation/calendar.js";
import { comparisonLabels } from "./period-answer.js";
import { labels } from "./snapshot.js";
import { computeProportion, isChangeRate, parseProportion } from "../../../../src/conversation/proportion.js";
import { clarificationChoices } from "./answer-controls.js";
import { purposeForTurn } from "../../../../src/conversation/contract.js";
import { compareValues } from "../../../../src/conversation/operations.js";
import { observationWindow } from "./selection-state.js";
import { activeTerms, timePatch } from "./edits.js";
import { aliases } from "./place-aliases.js";

export { observationWindow };

const aggregateWords = /合計|総数|平均|累計|トータル/;
export const asksEvent = q => /イベント|いべんと|催し|スゴ技|何かあった|グランドプラザ/.test(q);

export function createConversation(data, pair, log) {
  const last = log.at(-1);
  const bareCompare = /^(?:比較|比較して|比べて|比べる|差は|違いは)[?。]*$/;
  const otherSubject = /天気|気象|気温|降水|雨|電停|電車|トラム|市電|イベント|催し|ランキング|順位|上位/;
  const { sites, days, calendar } = data;
  const priorDate = (pl) => shiftDate(pl.date, -7);
  const hasFestival = (pl) => data.festival?.session.dateJst === pl.date;
  const attr = (a) => (a === null ? "全体" : labels[a]);
  const short = [
    "親水広場",
    "アーバンプレイス",
    "北口・西",
    "北口・中央",
    "北口・東",
    "駅構内・南",
    "南北自由通路",
    "地下道南口",
    "マルート前",
    "南口ロータリー",
    "マリエ富山",
    "CICビル",
    "パティオさくら",
    "市民プラザ",
    "NPC駐車場",
    "ユウタウン",
    "総曲輪フェリオ",
    "エルサカエ",
    "SOGAWA BASE",
    "中央通り",
    "北陸銀行",
    "旧P.O.BOX",
    "マツイ電器",
    "旧メンズトゥモロー",
    "インフェイズ",
    "千石町通り",
    "ミニ工房",
  ];
  const name = (p) => short[+p.locationId - 1] || p.displayName;
  const fmt = (n) => (n == null ? "—" : n.toLocaleString("ja-JP"));
  const day = (d) => d.slice(5).split("-").map(Number).join("/");
  const byId = (id) => sites.find((p) => p.locationId === id);
  const { read, exact, areaTotal, pool, comparePlaces: order, compareDays, peak, transitAccess: tramData } = readTools(data);
  const metricName = { hour: "時刻別", sum: "合計", mean: "平均", peak: "ピーク" };
  const span = (pl) => pl.from + "〜" + pl.to + "時台";
  const timeLabel = (pl) => (rangeMode(pl) ? span(pl) + " " + metricName[pl.metric] : pl.hour + "時台");
  const units = (pl) => (pl.metric === "mean" ? "件/時" : "件");
  const ageName = (pl) => (pl.age == null ? "全年代" : "推定" + attr(pl.age));
  const delta = (a, b) => Math.round((a - b) * 10) / 10;
  const signed = (n) => (n > 0 ? "+" + fmt(n) : fmt(n));
  function planMap(pl) {
    if (!rangeMode(pl)) return null;
    return { label: timeLabel(pl), unit: units(pl), values: new Map(sites.map((p) => [p.locationId, read(pl, p)])) };
  }
  function currentWeather(pl) {
    const rows = (data.weatherByDate.get(pl.date) ?? []).filter((x) => x.hourJst === pl.hour);
    return {
      temp: rows.find((x) => x.metricKey === "air_temperature_c")?.value ?? "—",
      rain: rows.find((x) => x.metricKey === "precipitation_mm")?.value ?? "—",
    };
  }
  function limitations(q) {
    if (
      /(移動人数|移動した|回遊|歩いた|行った|流れた|流入|流出|向かった|移った|移動経路|何人.*歩|歩行ルート|(?<!時)(?<!時台)から.*まで.*何人)/.test(
        q,
      )
    )
      return "path";
    if (/乗車人数|降車人数|実際に乗|乗った人|乗客|乗降|乗車数|乗ったの|乗った人数/.test(q)) return "riders";
    if (/リアルタイム|今の混雑/.test(q)) return "future";
    if (/売上予想|何個売|何食売|購買人数|来店人数|来店客数|売れる数|売上高|参加者数/.test(q)) return "sales";
    return null;
  }
  const blockedCopy = {
    path: [
      "移動人数は分かりません",
      "カメラごとの延べ通過数を収録しています。同じ人が2地点を通ったかは確認できず、差を移動人数として扱えません。",
    ],
    riders: [
      "実際の乗降人数は分かりません",
      "電停までの直線距離とダイヤ上の発車予定を調べられます。乗降実績は含まれていません。",
    ],
    future: [
      "リアルタイムの観測値はありません",
      "最新の実測日と発行済みの人流予測を確認できます。",
    ],
    sales: [
      "通過数から売上や来店人数は求められません",
      "来店や購入、参加の実績は収録されていません。周辺の人通りを調べて、お店の記録と照らし合わせてください。",
    ],
  };
  const normalize = (s) => s.normalize("NFKC").toLowerCase()
    .replace(/(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2})\s+(?=\d)/g, "$1の").replace(/\s/g, "");
  function findPlaces(q) {
    const hits = [];
    for (const p of sites) {
      for (const word of [p.displayName, ...(aliases[Number(p.locationId) - 1] || "").split("|")]) {
        const key = normalize(word),
          start = q.indexOf(key);
        if (key && start >= 0) hits.push({ p, start, end: start + key.length });
      }
    }
    const keep = [];
    for (const match of hits.sort((a, b) => b.end - b.start - (a.end - a.start))) {
      if (!keep.some((x) => x.p === match.p || (x.start < match.end && x.end > match.start))) keep.push(match);
    }
    const list = keep.sort((a, b) => a.start - b.start).map((x) => x.p);
    if (/富山駅(北口|構内|地下道)/.test(q) && !q.includes("マルート")) return list.filter((p) => p.locationId !== "09");
    return list;
  }
  function candidates(query) {
    const q = normalize(query).replaceAll("とやま", "富山").replaceAll("そうがわ", "総曲輪"),
      match = findPlaces(q);
    const key = (q.match(/富山駅北口|北口|富山駅南口|南口|富山駅|とやまえき|富山|総曲輪|そうがわ|総曲|中央通|駅/) ||
      [])[0];
    const region =
      key &&
      (/北口/.test(key)
        ? [3, 4, 5]
        : /南口/.test(key)
          ? [9, 10, 8]
          : /総|そう/.test(key)
            ? [17, 16, 19, 18]
            : /中央/.test(key)
              ? [20]
              : [9, 4, 7, 6, 10, 3, 5, 8]);
    const partial = sites.filter(
      (p) => q && (normalize(p.displayName + name(p)).includes(q) || q.includes(normalize(name(p)))),
    );
    return [
      ...new Set([
        ...match,
        ...partial,
        ...(region || []).map((n) => byId(String(n).padStart(2, "0"))).filter(Boolean),
      ]),
    ];
  }
  function pairFor(pl, other = pair) {
    return pl.length === 2 ? pl : [pl[0], [...other, ...pair, ...sites].find((p) => p !== pl[0])];
  }
  function decide(text, base, pending, period) {
    const q = normalize(text)
        .replaceAll("とやまえき", "富山駅")
        .replaceAll("とやま", "富山")
        .replaceAll("そうがわ", "総曲輪")
        .replaceAll("ひかく", "比較")
        .replaceAll("らんきんぐ", "ランキング")
        .replaceAll("てんき", "天気")
        .replaceAll("いべんと", "イベント"),
      found = findPlaces(q),
      options = candidates(q);
    const state = { ...base, areaIds: undefined, zoom: 0, all: false, blocked: null, answer: null, baseline: null, slots: undefined },
      note = [];
    const shop = /出店|ポップアップ|カフェ/.test(q);
    const selling = /試食|品ぞろえ|品揃え|仕込み|販売|売上|販促|試す商品/.test(q);
    const survey = /調査|調べる場所|視察|聞き取り/.test(q);
    if (shop || selling || survey) state.goal = shop ? "shop" : selling ? "sales" : "city";
    else if (found.length && found.some((p) => !base.places.includes(p))) state.goal = null;
    const weekCompare = period.week;
    const station = /富山駅|駅前|駅周辺|駅エリア/.test(q) &&
      !/マルート|南側|南口|北口|自由通路|構内|地下道|ロータリー/.test(q) &&
      found.every(p => p.locationId === "09");
    const weekdayMean = !!period.weekdays;
    // A new location or date only replaces the specified axis. In particular,
    // "土曜日の富山駅" must keep an already selected time, unit and age.
    const continuing = base.view === "usual" && pending && !/当日|前週|先週|グラフ|予測/.test(q);
    const usual = asksUsual(q, base.view === "usual") || continuing;
    state.date = period.date;
    state.forecast = period.forecast;
    if (period.issue) note.push(period.issue);
    const rank = q.match(/([1-9])(?:番目|位)/);
    if (rank && base.view === "rank") {
      const chosen = order(base)[+rank[1] - 1];
      if (chosen) found.splice(0, found.length, chosen);
      else note.push("該当する順位の地点がありません。");
    }
    const first = firstObservationHour(state.date);
    const timeInput = readTime(q, base.hour, pending, first);
    const range = timeInput.kind === "range";
    const clock = timeInput.kind === "hour" || timeInput.kind === "pair";
    if (timeInput.kind === "ask") note.push(timeInput.question);
    if ((period.pairedForecast || weekdayMean || weekCompare) && timeInput.kind === "pair")
      note.push("比較する時刻を1つ、または連続した時間帯を指定してください。");
    const attrQuery = q.replace(attributeReset, "");
    const band = attrQuery.match(/(\d+)代/),
      sex = /女性|女子/.test(attrQuery) ? 9 : /男性|男子/.test(attrQuery) ? 8 : null;
    const a = band ? +band[1] / 10 : /70歳以上/.test(attrQuery) ? 7 : /0~9歳|子供|子ども/.test(attrQuery) ? 0 : null;
    const group = clearsAttribute(q);
    const changeDate = period.explicit || period.forecast !== !!base.forecast || /日付|カレンダー/.test(q);
    if (found.length > 2) note.push("比較は2地点までです。");
    if (found.length) Object.assign(state, { places: found.slice(0, 2), area: null });
    else if (options.length) state.places = [options[0]];
    const compare =
      !isChangeRate(q) && !weekCompare && !period.dates && !usual && !period.pairedForecast && timeInput.kind !== "pair" &&
      (/比較|比べ|どっち|となら|違い|も追加|対比|^vs|差/.test(q) ||
        found.length === 2 ||
        (found.length === 1 && /と$/.test(q)));
    if (compare && !/(?:この|その)(?:差|違い)/.test(q) && !bareCompare.test(q) && state.places.length === 1 && !/催し|イベント|前週|先週/.test(q)) {
      state.places = pairFor(state.places, base.places);
      if (found.length && base.places.length === 1 && base.places[0] !== found[0] && !q.endsWith("と"))
        state.places.reverse();
    }
    Object.assign(state, timePatch(timeInput, q, base.hour, first));
    if ([...attrQuery.matchAll(/\d+代|70歳以上/g)].length > 1 || (/男性|男子/.test(attrQuery) && /女性|女子/.test(attrQuery)))
      note.push("属性は一度に1つ選べます。どの年代または性別を見ますか？");
    else if (a !== null && sex !== null) note.push("年代と性別は別集計です。どちらかを選んでください。");
    else if (a !== null && (!Number.isInteger(a) || a > 7))
      note.push("10代、20代、30代など10歳刻みで指定できます。70歳以上はひとつの区分です。");
    else if (a !== null || sex !== null || group) state.age = a ?? sex;
    const time = clock || range || changeDate || /正午|時間|時刻/.test(q);
    const filter = band || sex !== null || a !== null || group || /年代|属性|性別|年齢/.test(q);
    const trend = /推移|変化|折れ線|グラフ|時系列|時間別|時間帯別/.test(q);
    const high = /ピーク|ぴーく|いつ|何時|最大|一番|最も|混雑|混む/.test(q);
    const ranking =
      /ランキング|ランク|上位|多い順|順位|トップ/.test(q) ||
      (!/同じ場所|この場所|その場所|場所だけ|ピークが?どこ/.test(q) &&
        !(found.length && /変え|変更|訂正|切り替/.test(q)) && /どこ|場所/.test(q)) ||
      (!high && /人が多い|人通りが多い/.test(q));
    const transit = /電停|電車|トラム|市電|発車予定/.test(q);
    const weather = /天気|気象|気温|雨|降水|日照|晴れ/.test(q);
    const eventQuery = asksEvent(q);
    const zoom = /ズームアウト|縮小|引いて|遠く/.test(q) ? -1 : /ズームイン|拡大|寄って|近づ/.test(q) ? 1 : 0;
    const all = /全域|全地点を表示|地図全体|(?<!エリア)全体を見渡/.test(q);
    // 「エリアの合計から…の地点に」 describes the previous scope, not a new time aggregation.
    const aggregate = aggregateWords.test(q.replace(/エリアの?合計から(?=.+(?:地点|カメラ))/, ""));
    const hourlyOnly = /時刻別|時間別|1時間ごと/.test(q);
    // At startup, a question about a date + place without a selected hour
    // refers to the observation day. An active investigation keeps its window.
    const wholeDay = timeInput.kind === "inherit" && !hourlyOnly && base.view === "home" &&
      (weekdayMean || (period.explicit && !otherSubject.test(q) && !usual && !ranking && !trend && !high &&
        (!/予測|実測|実績/.test(q) || station || found.length || /人通り|通過数|人流/.test(q))));
    if (wholeDay) Object.assign(state, { from: first, to: 23, hour: first, metric: "sum" });
    if (aggregate) state.metric = /平均/.test(q) ? "mean" : "sum";
    else if (range) state.metric = rangeMode(base) ? base.metric : "sum";
    if (weekdayMean && !/時間あたり|時間当たり|時間平均|毎時/.test(q)) state.metric = "sum";
    if (hourlyOnly || clock) state.metric = "hour";
    if (usual) {
      state.view = "usual";
      const day = (continuing ? q + pending : q).match(/[日月火水木金土]曜/)?.[0];
      if (state.forecast) {
        state.view = "when";
        note.push("普段との比較には実測日を指定してください。");
      } else if (day && day !== weekday(state.date)) {
        note.push(state.date + "は" + weekday(state.date) + "です。基準にする" + day + "の日付を指定してください。");
      } else if (weekCompare || /先週|前週|昨週/.test(q)) {
        note.push("前週と直前4回の同曜日の平均のどちらと比べますか？");
      } else if (timeInput.kind === "pair" || /ピーク|何時|最も|最多/.test(q)) {
        note.push("普段と比べる時刻か、連続した時間帯を1つ指定してください。");
      }
      if (clock || (!range && !rangeMode(base))) state.metric = "hour";
      else {
        const same = rangeMode(base) && state.from === base.from && state.to === base.to;
        const metric = usualMetric(q, same ? base.metric : continuing ? usualMetric(pending) : undefined);
        if (!metric && !note.length)
          note.push(span(state) + "の合計と1時間あたりのどちらで普段の平均を出しますか？");
        state.metric = metric ?? "sum";
      }
    } else if (eventQuery || weekCompare) {
      state.view = "event";
      const explicit = found.length || /同じ場所|この場所|選択中|この地点|その場所/.test(q);
      if (eventQuery && !hasFestival(state)) note.push("この日の催事情報はありません。収録例は2026年6月13日です。");
      if (eventQuery && hasFestival(state) && !explicit && (base.view === "home" || /会場の近く|会場最寄り|グランドプラザ/.test(q)))
        state.places = [byId("17")];
    } else if (weather) state.view = "weather";
    else if (transit) Object.assign(state, { view: "tram", metric: "hour" });
    else if (all || zoom) Object.assign(state, { view: "map", all, zoom });
    else if (a !== null && sex !== null) state.view = "filter";
    else if ((ranking || (survey && !found.length)) && !rank && !compare) {
      state.view = "rank";
      state.area = /富山駅|駅前|駅周辺|駅エリア/.test(q)
        ? "1"
        : /総曲輪|西町/.test(q)
          ? "2"
          : /全域|全地点|市内全体/.test(q)
            ? null
            : base.view === "rank"
              ? base.area
              : null;
    } else if (high || trend) state.view = "chart";
    else if (shop && found.length < 2) {
      state.view = "compare";
      if (!found.length && base.view === "home") {
        state.places = ["09", "17"].map(byId);
        if (!time && !aggregate) Object.assign(state, { metric: "sum", from: 12, to: 14, hour: 12 });
      } else state.places = pairFor(state.places, base.places);
    } else if (compare && (/比較|比べ|どっち|違い|差/.test(q) || (!filter && !time))) state.view = "compare";
    else if (filter) state.view = base.view === "rank" && !found.length ? "rank" : "filter";
    else if (time || aggregate)
      state.view = (base.view === "tram" || base.view === "rank") && !found.length && !changeDate ? base.view : "when";
    else if (rank && base.view === "rank") state.view = "chart";
    else if (found.length || options.length || /地点|探す|検索|周辺|駅/.test(q)) state.view = "find";
    else if (/通過|人数|人流|人通り|何人|試食|品ぞろえ|品揃え|仕込み|販売|売上|販促/.test(q)) state.view = "chart";
    else state.view = "help";
    if (high && state.view === "chart" && !aggregate) state.metric = "peak";
    // A bare district correction keeps the current granularity. Naming a
    // camera explicitly always switches back to that camera.
    const district = /富山駅|駅前|総曲輪|西町/.test(q) && !/フェリオ|マルート/.test(q) &&
      found.every(p => ["09", "17"].includes(p.locationId));
    const stationCorrection = base.places.length === 1 && !base.areaIds && !period.explicit &&
      !/周辺|駅前|エリア|人通り|人流|通過数/.test(q);
    const areaQuery = /エリア|地域別|地区別/.test(q) ||
      (base.areaIds && district && found.length <= 1 && !ranking && !trend && !high) ||
      (station && !stationCorrection && !ranking && !shop && !selling && !survey && !high && !trend);
    const ids = areaQuery
      ? [...new Set([...q.matchAll(/富山駅|駅前|駅周辺|駅エリア|総曲輪|西町/g)].map(([word]) => word.includes("駅") ? "1" : "2"))]
      : [];
    if (ids.length === 1 && compare && base.areaIds?.length === 1 && ids[0] !== base.areaIds[0])
      ids.unshift(base.areaIds[0]);
    const follow = !found.length && base.areaIds &&
      (time || filter || aggregate || compare || /どちら|通過数|人流|人通り|[%割]|パーセント/.test(q));
    if (!usual && (ids.length || follow) && !/ランキング|上位|順位|地点別|多い順|トップ/.test(q) &&
        !["weather", "tram", "map"].includes(state.view) && (!eventQuery && (state.view !== "event" || weekCompare))) {
      const areaIds = ids.length ? ids : base.areaIds;
      Object.assign(state, { areaIds, area: null, view: "compare", all: true, places: base.places });
      // 合計 alone refers to adding sites at the selected time, not the whole observation day.
      if (!wholeDay && !range && !clock && !/平均/.test(q)) state.metric = base.metric === "peak" ? "hour" : base.metric;
      if (/ピーク|何時|推移|グラフ|時間別/.test(q))
        note.push("エリア合計は時刻を1つ、または連続する時間帯で指定してください。");
    }
    const correction = (found.length === 1 || filter || clock || range || aggregate || changeDate || ids.length === 1) &&
      !timeInput.slots && !usual && !weekCompare && !otherSubject.test(q) &&
      !/何件|通過数|人通り|人流|比較|比べ|差|率|%|パーセント|グラフ|折れ線|推移|当日だけ|前週|先週|昨週|来週|翌週/.test(q);
    if (correction && state.areaIds && base.baseline === "week" && !state.forecast)
      state.baseline = "week";
    if (correction && !state.areaIds && ["find", "when", "filter"].includes(state.view)) {
      if (!state.forecast && (base.baseline === "usual" || base.view === "usual")) state.view = "usual";
      else if (!state.forecast && (base.baseline === "week" || base.view === "event")) state.view = "event";
      else if (base.view === "chart" && !changeDate) state.view = "chart";
    }
    if (state.metric === "peak") state.hour = peak(state) ?? state.hour;
    state.blocked = limitations(q);
    if (state.blocked) return [state, ""];
    return [state, note.join(" ")];
  }
  // Evaluate the available UI capabilities separately from generating a reply.
  const consult =
    /おすすめ|オススメ|お勧め|向いて|向き|出店|カフェ|ポップアップ|下見|試食|品ぞろえ|品揃え|仕込|販売|販促|売上|現地調査|視察|作戦|戦略|対策|判断|企画|提案|アドバイス|どのよう|どうす|どう思|どうした|どう見|どうして|良さそう|よさそう|がいい|がよい|が良い|すべき|なぜ|何故|原因|事情|解釈|理由|要因|背景|根拠|仮説|考察|傾向|分析して|説明して|教えてほしいこと|まとめ|要約|エージェント|相関|影響|計画|改善|増や|集客|見込み(?!の?(?:推移|グラフ|折れ線))|気をつけ|見方|注意点|具体的/;
  const external =
    /店舗の営業時間|営業時間|駐車料金|家賃|賃料|出店料|空き店舗|空き物件|飲食店を|店名|口コミ|予約|ホテル|観光スポット|おすすめの店|おすすめのカフェ|ランチ|レストラン|運賃|乗り換え|乗換|バス停|ルート案内|道順|何分で|トイレ|駐車場の空き|リアルタイムの運行|予算|地価|競合店|人口|通行人の住所|経路案内|最短経路|徒歩何分|混雑の理由を断定/;
  const reason = /なぜ|なんで|何故|原因|事情|解釈|理由|要因|背景|どうして|影響|相関|根拠/;
  const condition = (pl) => pl.date + (pl.forecast ? " 予測" : " 実測") + " ・ " +
    (pl.baseline === "pair" && pl.slots ? pl.slots.join("時台と") + "時台" : timeLabel(pl)) + " ・ " + ageName(pl) +
    (pl.view === "usual" ? " ・ 直前4回の" + weekday(pl.date) : "");
  function usualAnswer(pl) {
    const from = rangeMode(pl) ? pl.from : pl.hour;
    const to = rangeMode(pl) ? pl.to : pl.hour;
    const count = (n) => n == null ? "欠測" :
      n.toLocaleString("ja-JP", { maximumFractionDigits: pl.metric === "mean" ? 1 : 2 }) + units(pl);
    const refs = [
      "富山市 AI カメラの延べ通過数。催事の有無を問わず、同じ時間帯の実測がそろう日だけを平均します。",
      "増減率は（当日 − 普段）÷ 普段 × 100。欠測時や普段が0件の場合は算出しません。",
    ];
    const rows = pl.places.map(site => {
      const { now, before, validDays, percent, days } = compareUsual(pl.date, from, to, pl.metric,
        (date, hour) => data.measured.get(date)?.observe(site, hour, pl.age) ?? null);
      refs.push(name(site) + "　" + days.map(d => day(d.date) + " " + count(d.value)).join("、"));
      const gap = compareValues(before, now).difference;
      return [name(site) + "（有効" + validDays + "/4日）", count(before), count(now),
        gap == null ? "欠測" : (gap > 0 ? "+" : "") + count(gap),
        percent == null ? (gap == null ? "算出不可（欠測）" : "算出不可（基準0件）") : signed(Math.round(percent * 10) / 10) + "%"];
    });
    const unit = pl.metric === "mean" ? "1時間あたりの通過数" :
      pl.metric === "sum" ? (to - from + 1) + "時間の合計" : pl.hour + "時台の通過数";
    return {
      label: "普段との比較",
      body: unit + "を直前4回の" + weekday(pl.date) + "の平均と比べました。地図は当日の値です。",
      table: { head: ["地点", "普段の平均", "当日", "差", "増減率"], rows },
      refs, locations: pl.places.map(p => p.displayName),
    };
  }
  const siteNames = (pl) => pl.places.map(name).join("、");
  function prepare(pl) {
    const next = { ...pl, answer: null };
    if (next.metric === "peak") next.hour = peak(next) ?? next.hour;
    if (next.view === "rank" && !next.blocked) {
      const first = order(next).slice(0, 2);
      if (first.length) next.places = first;
    }
    return next;
  }
  // The standard comparison card has a single time axis and ranks descending.
  // Check the requested dimensions before accepting that card as a complete answer.
  function resolveRequest(q, base, plan, period, share) {
    const answer = (task, operation, preview, extra = {}) => ({ task, operation, q, mode: "agent", preview, ...extra });
    const show = (task) => ({ task: prepare(task), mode: "component", q });
    const ask = (question, clarify, extra) => answer(base, "clarify", "条件を確認",
      { issue: "clarify", question, clarify, ...extra });
    const ordinal = q.match(/(\d+)(番目|位)/);
    const located = findPlaces(q).length > 0;
    const prevRank = base.view === "rank" ? base : log.findLast((x) => !x.issue && x.result.view === "rank")?.result;
    const stations = (x) => (x.area === "1" ? "富山駅周辺" : x.area === "2" ? "総曲輪・西町" : "全域");
    if (ordinal && prevRank && !located && !/上位|トップ/.test(q)) {
      const place = order(prevRank)[Number(ordinal[1]) - 1];
      if (!place) return ask("その順位の地点がありません。何位を見ますか？");
      const context = /\d時|\d代/.test(q)
        ? { ...prevRank, hour: plan.hour, age: plan.age, metric: plan.metric }
        : prevRank;
      return show({
        ...context,
        ...(period.explicit ? { date: plan.date, forecast: plan.forecast, age: plan.age } : {}),
        places: [place],
        view: /電停|トラム/.test(q) ? "tram" : "chart",
        metric: /電停|トラム/.test(q) ? "hour" : context.metric,
      });
    }
    const least = /一番少な|最も少な|最少|最小|少ない順|一番空い|最下位|一番人が少な/.test(q);
    const follow =
      last?.clarify === "least" && /上位|表示|画面|全体|全部|全域|全地点|駅周辺|エリア|すべて|全て|全\d+地点/.test(q);
    if ((least || follow) && !/何時|いつ|時間帯/.test(q)) {
      const top = q.match(/(?:上位|トップ)(\d+)?|表示中|画面/);
      const all = /全体|全部|全域|全地点|駅周辺|全て|すべて|エリア|全\d+地点/.test(q);
      const ctx = { ...base, date: plan.date, forecast: plan.forecast, view: "rank", area: /富山駅/.test(q) ? "1" : /総曲輪|西町/.test(q) ? "2" : base.area };
      if (/\d+時/.test(q)) Object.assign(ctx, { hour: plan.hour, metric: "hour" });
      if (/代|女性|男性/.test(q) || clearsAttribute(q)) ctx.age = plan.age;
      if (!top && !all && base.view === "rank" && /その中|この中|それら|ここで/.test(q) && order(ctx).length > 5)
        return ask("表示中の上位5地点と、" + stations(ctx) + "の全対象地点のどちらで比べますか？", "least");
      const subset = !top && !all && !located && base.view !== "rank";
      return answer(ctx, "minimum", "少ない地点を確認", {
        count: top ? Number(top[1] || 5) : null,
        subset,
        scope: subset ? siteNames(base) : stations(ctx),
        context: condition(ctx) + "　" + (subset ? siteNames(base) : stations(ctx)),
      });
    }
    if (
      !located &&
      base.places.length === 2 &&
      /そっち|そちら|多い方|多かった方|少ない方|少なかった方|勝った方|おすすめの方/.test(q)
    ) {
      const [a, b] = base.places,
        x = read(base, a),
        y = read(base, b);
      const suggested = last?.answer?.focus;
      if (suggested && /そっち|そちら/.test(q) && base.places.includes(suggested)) {
        plan.places = [suggested];
      } else {
        if (/そっち|そちら/.test(q) || x == null || y == null || x === y)
          return ask(name(a) + "と" + name(b) + "のどちらを見ますか？", "place");
        plan.places = [x > y !== /少な/.test(q) ? a : b];
      }
      if (["help", "compare", "rank"].includes(plan.view)) plan.view = "chart";
    }
    const timeInput = readTime(q, base.hour, undefined, firstObservationHour(plan.date));
    const hasPeriod = timeInput.kind !== "inherit";
    const source = {
      ...plan,
      places: located ? findPlaces(q).slice(0, 2) : plan.places.length === 1 ? plan.places : base.places,
      view: "chart",
      metric: hasPeriod || aggregateWords.test(q) ? plan.metric : base.metric,
    };
    const rate = isChangeRate(q);
    const previousSlots = base.slots;
    if (share) {
      const purpose = "derive.proportion";
      if (share.kind === "invalid")
        return ask("試算する割合を0〜100％の範囲で1つ指定してください。", "factor", { purpose });
      // A ratio phrase may omit the sum words that carry an area forward, so
      // also check the committed area. An explicit site always takes priority.
      if (plan.areaIds || (base.areaIds && !located))
        return ask("割合を掛ける観測地点を1つ指定してください。", "place", { purpose });
      const slots = timeInput.kind === "pair" ? timeInput.slots : hasPeriod ? undefined : previousSlots;
      if (share.kind === "ambiguous" || rate)
        return ask("通過数に割合を掛けますか？ それとも実測の増減率を調べますか？", "intent",
          { pendingRatio: share.ratio, pendingTask: source, pendingSlots: slots });
      if (slots)
        return ask(slots.join("時台と") + "時台のどちらで試算しますか？", "hour",
          { purpose, pendingSlots: slots, pendingRatio: share.ratio, pendingTask: source, parameters: share.parameters });
      return answer({ ...source, baseline: null, slots: undefined, goal: null }, "share",
        "指定の割合で試算", { ratio: share.ratio, parameters: share.parameters });
    }
    const best =
      /(?:1|一)時間(?:だけ|のみ|に|なら|を|限定)|どこで何時|何時にどこ|ベストな1時間/.test(q) &&
      !/時間後|時間前|1時間平均/.test(q);
    const followHours = inheritedSlots(q, base, plan, period, timeInput);
    if (timeInput.kind === "pair" || followHours) {
      const slots = timeInput.slots ?? followHours;
      return answer(
        { ...source, metric: "hour", hour: slots.includes(base.hour) ? base.hour : slots[0] },
        "hours",
        "時刻を比較",
        { slots, rate, context: source.date + (source.forecast ? " 予測" : " 実測") + " ・ " + slots.join("時台と") + "時台 ・ " + ageName(source) },
      );
    }
    if (rate) {
      if (base.view !== "event" && !/先週|前週/.test(q) && plan.view !== "event")
        return ask("前週の同じ時刻と比べますか？ それとも2つの時刻を比べますか？", "rate");
      return answer({ ...source, view: "event" }, "rate", "前週からの増減率");
    }
    if (best) {
      const windowed = hasPeriod ? plan : { ...base, date: plan.date, forecast: plan.forecast };
      return answer(
        { ...source, from: windowed.from, to: windowed.to, metric: "hour" },
        "best",
        "地点と時間をまとめて比較",
        { context: source.date + (source.forecast ? " 予測" : " 実測") + " ・ " + span(windowed) + "から1時間 ・ " + ageName(source) },
      );
    }
    if (!located && /そっち|そちら|多い方|少ない方/.test(q) && !consult.test(q)) return show(plan);
  }
  function computeReply(req) {
    const { task: pl, operation: op } = req;
    if (op === "clarify") return { title: req.question, body: "地図はそのままにしています。" };
    const refs = [pl.forecast ? "発行済みの人流予測" : "富山市 AIカメラ人流データ ・ " + ageName(pl) + "の延べ通過数"];
    const meta = { refs, locations: pl.places.map((p) => p.displayName) };
    const fail = (body) => ({ issue: "missing", title: "この条件では計算できません", body });
    const num = (n) => fmt(n) + units(pl);
    const pct = (percent) => percent == null ? "基準が0件のため算出不可"
      : percent === 0 ? "変化なし"
      : fmt(Math.round(Math.abs(percent) * 10) / 10) + "％" + (percent > 0 ? "増" : "減");
    if (op === "minimum") {
      const sorted = req.subset
        ? pl.places.filter((p) => read(pl, p) != null).sort((a, b) => read(pl, b) - read(pl, a))
        : order(pl);
      const list = sorted.slice(0, req.count ?? sorted.length);
      if (!list.length) return fail("対象となる地点に観測値がありません。");
      const min = read(pl, list.at(-1)),
        ties = list.filter((p) => read(pl, p) === min);
      const focus = ties.length <= 2 ? { ...pl, view: "chart", places: ties } : prepare(pl);
      return {
        ...meta,
        locations: ties.map((x) => x.displayName),
        mapState: focus,
        label: "地点別の比較",
        title: ties.map(name).join("、") + "が最少の" + num(min),
        body:
          req.scope +
          "の" +
          (req.count ? "上位" : "有効") +
          list.length +
          "地点で比較しました。" +
          (ties.length > 2 ? "同数の地点が複数あるため、地図はランキングを維持しています。" : ""),
      };
    }
    if (op === "best") {
      const choices = req.analysis?.hourly.map(({ id, hour, count }) => ({ p: byId(id), hour, n: count })) ?? [];
      if (!req.analysis) {
        for (const p of pl.places)
          for (let hour = pl.from; hour <= pl.to; hour++) {
            const n = read(pl, p, hour);
            if (n != null) choices.push({ p, hour, n });
          }
        choices.sort((a, b) => b.n - a.n);
      }
      if (!choices.length) return fail("指定時間内に有効な観測値がありません。");
      const top = choices[0],
        ties = choices.filter((x) => x.n === top.n);
      refs.push(span(pl) + "の地点ごとの1時間値を比較。欠測は除外。");
      const facts = [];
      const prior = req.analysis?.week[0];
      const usual = req.analysis?.usual[0];
      if (prior) facts.push("候補と同じ地点・時刻の前週は" +
        (prior.before == null ? "欠測" : num(prior.before)) + "です。");
      if (usual) facts.push("過去4週の同じ曜日・時刻の平均は" +
        (usual.validDays ? num(Math.round(usual.average * 10) / 10) + "（有効" + usual.validDays + "日）" : "算出不可") + "です。");
      return {
        ...meta,
        focus: ties.length === 1 ? top.p : null,
        mapState: { ...pl, hour: top.hour },
        ...(facts.length && { facts }),
        label: "出店候補の比較",
        title: name(top.p) + "の" + top.hour + "時台が最多の" + num(top.n),
        body:
          span(pl) +
          "のうち、人通りを重視するならこの1時間が候補です。" +
          (ties.length > 1 ? "同数の候補がほかに" + (ties.length - 1) + "件あります。" : ""),
        table: {
          head: ["地点", "最多の時間帯", "通過数"],
          rows: pl.places.map((p) => {
            const v = choices.find((x) => x.p === p);
            return [name(p), v ? v.hour + "時台" : "—", v ? num(v.n) : "データなし"];
          }),
        },
        advice: "通過数は来店人数とは異なります。現地で立ち止まりやすさも確認しましょう。",
      };
    }
    if (op === "hours" || op === "rate") {
      const week = op === "rate",
        [t, u] = req.slots || [];
      const headings = week ? [day(priorDate(pl)), day(pl.date)] : [t + "時台", u + "時台"];
      const rows = pl.places.map((p) => {
        const counts = week ? compareDays(pl, p) : { before: read(pl, p, t), now: read(pl, p, u) };
        const { before: a, now: b } = counts;
        const percent = week ? counts.percent : compareValues(a, b).percent;
        const valid = a != null && b != null;
        return [
          name(p),
          a == null ? "—" : num(a),
          b == null ? "—" : num(b),
          valid ? (week || req.rate ? pct(percent) : signed(delta(b, a)) + units(pl)) : "欠測",
        ];
      });
      if (rows.every((r) => r[3] === "欠測")) return fail("比較には両方の観測値が必要です。");
      const change = week || req.rate;
      refs.push(
        change
          ? "増減率は（後の値 − 基準値）÷ 基準値 × 100。小数第1位まで表示。"
          : "差は" + headings[1] + "から" + headings[0] + "を引いた値です。",
      );
      return {
        ...meta,
        slots: week ? null : req.slots,
        label: week ? "前週との比較" : "時間別の比較",
        condition: week ? condition(pl) : req.context,
        title: headings.join(" → ") + " の" + (change ? "増減率" : "通過数の差"),
        body: rows.map((r) => r[0] + "は" + r[3]).join("、") + "。",
        table: { head: ["地点", ...headings, change ? "増減率" : "差"], rows },
        advice: week ? "前週の同じ曜日・時間帯の実測と比較しています。" : "",
      };
    }
    if (op === "share") {
      const ratio = req.ratio;
      const parameters = { ...req.parameters, factor: ratio / 100 };
      const { outputUnit, rounding } = parameters;
      const label = outputUnit === "枚" ? "必要枚数" : outputUnit === "個" ? "必要個数" : "割合";
      const calculated = pl.places.map(p => {
        const base = exact(pl, p);
        return { name: name(p), base, value: computeProportion(base, ratio, parameters) };
      });
      if (calculated.every(r => r.base == null))
        return fail("試算に必要な通過数が欠測です。別の時間帯や地点を選んでください。");
      const rows = calculated.map(r => [r.name, r.base == null ? "欠測" : num(r.base),
        r.base == null ? "—" : fmt(r.base * ratio / 100), r.value == null ? "—" : fmt(r.value) + (outputUnit === "件" ? units(pl) : outputUnit)]);
      const policy = rounding === "ceil" ? "端数は切り上げます。" : "小数部分も含めて計算します。";
      const formula = "延べ通過数 × " + fmt(ratio) + "％";
      refs.push(formula + "。 " + policy);
      return {
        ...meta,
        proportion: { ratio, parameters, unit: units(pl), rows: calculated },
        label: label + "の試算",
        title: rows.length === 1 ? (outputUnit === "件" ? "試算結果は" : label + "の目安は") + rows[0][3] : "地点ごとの試算",
        body: formula + "。 " + policy,
        table: { head: ["地点", "延べ通過数", "× " + fmt(ratio) + "％", "試算結果"], rows },
        advice: "割合は利用者の仮定です。延べ通過数は実人数や来店人数を表しません。",
      };
    }
  }

  function inheritedSlots(q, base, plan, period, time) {
    if (!base.slots || time.kind !== "inherit" || period.week || period.pairedForecast ||
        period.weekdays || otherSubject.test(q) || /期間|合計|平均|時間別|グラフ|時系列|ピーク|最も|何時/.test(q)) return;
    if (base.slots.every(hour => hour >= firstObservationHour(plan.date)) &&
        (isChangeRate(q) || findPlaces(q).length || period.explicit || clearsAttribute(q) || /代|比較|差|女性|男性|属性|性別/.test(q)))
      return base.slots;
  }

  // Resolve references only against adjacent successful readings. A manual
  // change, clarification or different selection breaks the chain.
  function recentDates(base) {
    const valid = item => item && !item.issue && !item.manual && item.result &&
      !item.result.forecast && !item.result.slots && item.result.metric !== "peak" &&
      item.result.version === base.version;
    if (!valid(last) || last.result !== base) return;
    if (last.comparison?.kind === "dates") return last.comparison.dates;
    const previous = log.at(-2);
    const reading = item => valid(item) && !item.comparison && item.mode !== "agent" &&
      ["when", "find", "filter", "chart", "compare"].includes(item.result.view);
    if (!reading(previous) || !reading(last)) return;
    const a = previous.result;
    const scope = p => p.areaIds ? "area:" + [...p.areaIds].sort() : p.places.map(s => s.locationId).sort().join(",");
    if (a.date === base.date || scope(a) !== scope(base) || a.age !== base.age || a.metric !== base.metric ||
        (rangeMode(base) ? a.from !== base.from || a.to !== base.to : a.hour !== base.hour)) return;
    return [a.date, base.date].sort();
  }

  function dateRequest(q, plan, dates) {
    const explain = reason.test(q) || /天気|気温|雨|気象/.test(q);
    const task = { ...plan, view: plan.areaIds ? "compare" : "when", slots: undefined, baseline: null };
    // Bare comparisons share the compact form used by resolveComparison.
    const comparison = bareCompare.test(q) ? { kind: "dates", dates } : { kind: "dates", dates, explain };
    return { task, mode: "component", comparison, q,
      purpose: explain ? "explain.result" : isChangeRate(q) ? "compare.rate" : "compare.difference",
      preview: comparisonLabels.dates, context: dates.join("・") + " ・ " + timeLabel(task) + " ・ " + ageName(task) };
  }

  function resolveComparison(q, plan, base, period) {
    if (otherSubject.test(q) || plan.view === "usual") return;
    const time = readTime(q, base.hour, undefined, firstObservationHour(plan.date));
    if (plan.areaIds) {
      const slots = time.slots ?? inheritedSlots(q, base, plan, period, time);
      if (slots) return { kind: "hours", dates: [plan.date], slots };
    }
    if (period.pairedForecast) return { kind: "forecast", dates: [plan.date] };
    if (period.weekdays) return { kind: "weekday", dates: period.weekdays };
    if (/増減率|何%|なぜ|理由/.test(q)) return;
    if (!plan.forecast && (period.week || plan.baseline === "week") && (plan.areaIds || /翌週|来週/.test(q)))
      return { kind: "dates", dates: [priorDate(plan), plan.date] };
    if (!bareCompare.test(q)) return;
    const readable = p => p && ["find", "chart", "filter", "when", "compare"].includes(p.view);
    const b = base;
    if ((!readable(b) && b.view !== "map") || b.metric === "peak" || b.slots) return;
    const scope = p => (p.areaIds ?? p.places.map(site => site.locationId)).slice().sort().join(",");
    const currentScope = scope(b);
    // The current selection can have changed through playback or a manual
    // control after the last answer. Only look for a compatible other reading.
    for (const item of log.slice().reverse()) {
      if (item.issue || item.manual || item.comparison) continue;
      const a = item.result;
      if (!readable(a) || a.slots || scope(a) !== currentScope || a.age !== b.age || a.metric !== b.metric) continue;
      const sameDate = a.date === b.date;
      const sameSource = !!a.forecast === !!b.forecast;
      const sameTime = rangeMode(b) ? a.from === b.from && a.to === b.to : a.hour === b.hour;
      let comparison;
      if (sameDate && sameSource && b.metric === "hour" && !sameTime)
        comparison = { kind: "hours", dates: [b.date], slots: [a.hour, b.hour] };
      else if (!sameDate && !a.forecast && !b.forecast && sameTime && a.version === b.version && item.mode !== "agent")
        comparison = { kind: "dates", dates: [a.date, b.date].sort() };
      else if (sameDate && !sameSource && sameTime)
        comparison = { kind: "forecast", dates: [b.date] };

      if (comparison) {
        Object.assign(plan, { places: b.places, areaIds: b.areaIds, all: b.all, area: b.area });
        return comparison;
      }
    }
  }

  function pendingQuestion(text, base) {
    if (!last?.resume || last.result !== base) return;
    const q = normalize(text);
    // Only an answer to the outstanding question may consume uncommitted
    // conditions. A new request such as "14時のグラフ" starts from base.
    const quickTime = /^(?:(?:午前|午後|朝|夕方|夜)の?)?(?:[\d〇一二三四五六七八九十]+時台?|正午|\d+:00)(?:まで|から)?(?:です|で)?[。!?]?$/;
    const quickCondition = /^(?:合計|平均|総数|時間平均|1時間あたり|[0-7]0代|男性|女性|全体|全年代|全属性)(?:だけ|で|にして|です)?[。!?]?$/;
    if (quickTime.test(q)) return last.query;
    if (last.clarify !== "start" && last.clarify !== "end" && quickCondition.test(q)) return last.query;
  }

  async function readRequest(text, base, signal, pending) {
    const normalized = normalize(text);
    const active = activeTerms(normalized);
    if (active !== normalized) text = active.trim();
    let q = normalize(text);
    // A retraction with no replacement is not a request to repeat the previous result.
    if (/^(?:さっきの|今の|それ|前の)[、,]?(?:やっぱり|やっぱ)?(?:変更したいけど[、,]?(?:ちょっと)?待って|違う(?:かも)?|間違えた|取り消し)[。!?]?$/.test(q))
      return { task: base, mode: "agent", issue: "unknown", q, purpose: "clarify" };
    if (last?.clarify === "rate" && /^(?:前週|先週|昨週|\d+時台?と\d+時台?)(?:で|と比較|と比べて)?[。?]?$/.test(q)) {
      text += "と比較した増減率";
      q = normalize(text);
    }
    const period = resolveDate(text, { date: base.date, forecast: !!base.forecast }, calendar);
    const reference = /(?:この|その|さっきの|両日|2日間の)(?:差|違い|増減|変化)|差の理由|差が出た/.test(q);
    const follow = bareCompare.test(q) || reference || isChangeRate(q) || /^(?:なぜ|なんで|どうして|理由|その理由|原因|要因)/.test(q) ||
      (last?.comparison?.kind === "dates" && /理由|要因|原因|どうして|なぜ|何%|増減率|天気|気温|雨/.test(q));
    if (follow && !pending && !external.test(q) && !limitations(q) && !period.explicit && !period.issue && !period.week &&
        !findPlaces(q).length && !/代|性別|女性|男性|全年|時台|\d時|解除|リセット|電車|電停|イベント|予測|エリア|ランキング|先週|前週|合計|平均|グラフ/.test(q) &&
        readTime(q, base.hour).kind === "inherit") {
      const dates = recentDates(base);
      if (dates) return dateRequest(q, base, dates);
      if (reference && !base.baseline && base.view !== "event" && (base.areaIds ?? base.places).length === 1)
        return { task: base, mode: "agent", issue: "notice", q, notice: "どの2日を同じ条件で比べますか？" };
    }
    if (pending && last.resumeForecast && /全体|全年代|全属性/.test(q) && !period.explicit)
      period.pairedForecast = true;
    if (period.explicit && !period.issue && base.forecast && !period.week && !period.dates &&
        !/実測|実績|実際の通過|予測|予想|予報|直近|最新|前週|先週|昨週/.test(q) && calendar.predicted.has(period.date))
      period.forecast = true;
    const weekdays = !period.dates && !otherSubject.test(q) && /平日/.test(q) && /平均/.test(q) ? recentWeekdays(period.date) : null;
    period.weekdays = weekdays;
    if (weekdays && !period.issue) {
      const date = weekdays.findLast(day => calendar.observed.has(day));
      if (!date || period.forecast) period.issue = "直近の平日5日間に実測がある日付を指定してください。";
      else period.date = date;
    }
    await data.ensure(period.date, signal);
    signal.throwIfAborted();
    const first = firstObservationHour(period.date);
    base = { ...base, ...observationWindow(base, period.date) };
    const [plan, notice] = decide(text, base, pending, period);
    if (pending && last.clarify === "attribute" && base.view === "tram" && plan.age == null)
      plan.view = "tram";
    if (pending && readTime(q, base.hour, pending, first).kind === "range" && readTime(q, base.hour, undefined, first).kind !== "range") {
      if (base.metric === "mean" && plan.view !== "usual") plan.metric = "mean";
      if (["compare", "chart", "rank", "event"].includes(base.view)) plan.view = base.view;
    }
    if (last?.clarify === "place" && findPlaces(q).length === 1 && plan.view === "find") plan.view = "chart";
    const hasPlace = findPlaces(q).length > 0;
    const multi = /天気|気温|雨/.test(q) && /イベント|催し|電停|ランキング/.test(q);
    const explain =
      consult.test(q) || reason.test(q) || multi || /一言で|どう読む|どう考え|どこを選|どちらを選|どっちを選/.test(q);
    if (reason.test(q) && base.view === "event" && !hasPlace && !period.explicit &&
        !multi && !/天気|気象|電停|グラフ|折れ線|推移|ランキング/.test(q)) {
      // A question about the reason for a previous change must not invent
      // a second location just because the question includes 「差」.
      plan.view = "event";
      plan.places = base.places;
    }
    const noSource = external.test(q);
    const compareIntent = /出店|下見|売る|販売/.test(q);
    if (/前週|先週/.test(q) && /比べ|比較|差|増え|減っ|変化|違い/.test(q)) plan.view = "event";
    if (
      plan.view !== "usual" && /同じ条件|そのまま|このまま|さっきの|その結果|その理由|その差/.test(q) &&
      !hasPlace &&
      !/グラフ|折れ線|推移|ランキング|電停|イベント|天気|前週|先週/.test(q)
    ) {
      plan.places = base.places;
      plan.view = base.view === "home" || (base.view === "usual" && plan.forecast) ? "chart" : base.view;
    }
    if (
      (compareIntent || (explain && /どっち|どちら|おすすめ/.test(q))) &&
      base.view !== "home" &&
      !hasPlace &&
      !/ランキング|上位/.test(q)
    ) {
      plan.places = base.places;
      if (plan.view === "rank" && base.view !== "rank") plan.view = plan.places.length === 2 ? "compare" : "chart";
      if (plan.view === "compare" && plan.places.length === 1) plan.view = "chart";
    }
    if (/前週|先週/.test(q) && plan.view === "when" && base.view === "rank") plan.view = "rank";
    if (/^(そこ|その場所|ここ|同じ場所|同じ地点|そこの)/.test(q) && !hasPlace && !/順位|ランキング/.test(q)) {
      plan.places = base.places;
      if (plan.view === "rank") plan.view = base.view === "rank" ? "rank" : "chart";
    }
    if (plan.view === "help" && explain && base.view !== "home") plan.view = base.view;
    if (plan.view === "help" && /どっち|どちら/.test(q)) plan.view = base.places.length === 2 ? "compare" : "chart";
    if (multi && /イベント|催し/.test(q)) plan.view = "event";
    if (!plan.blocked && !notice && plan.age != null && plan.view === "tram" &&
        /\d+代|\d+歳|女性|男性|女子|男子|子供|子ども/.test(q))
      return { task: plan, mode: "agent", issue: "notice", clarify: "attribute", q,
        notice: "路面電車の発車予定は年代・性別で絞り込めません。属性を外して同じ地点・時刻の発車予定を見ますか？" };
    if (!plan.blocked && !notice && plan.age != null && (period.pairedForecast || plan.forecast || !days.get(plan.date).hasAttributes)) {
      return {
        task: plan,
        mode: "agent",
        issue: "notice", clarify: "attribute",
        resumeForecast: period.pairedForecast,
        notice: "この日付・種別では年代・性別がありません。「全体で」と続けると同じ地点・時間帯で集計します。",
        q,
      };
    }
    if (!plan.blocked && !notice && !noSource) {
      // Resolve an explicit factor before a component or a comparison can
      // select the wrong operation, including on a previous area or pair.
      const share = parseProportion(q, last?.issue ? undefined : last?.answer?.proportion?.parameters);
      if (period.dates) {
        if (share || plan.metric === "peak" || readTime(q, base.hour).kind === "pair")
          return { task: base, mode: "agent", issue: "notice", q, notice: "両日に共通する時刻か時間帯を1つ指定してください。" };
        return dateRequest(q, plan, period.dates);
      }
      if (share) return resolveRequest(q, base, plan, period, share);
      const comparison = resolveComparison(q, plan, base, period);
      if (comparison) {
        plan.view = plan.areaIds ? "compare" : "when";
        const { dates, slots, kind } = comparison;
        const dateLabel = kind === "weekday" ? dates[0] + "〜" + dates.at(-1) : dates.join("・");
        const time = slots ? slots.join("時台・") + "時台" : timeLabel(plan);
        return { task: plan, mode: "component", comparison, q, preview: comparisonLabels[kind],
          context: dateLabel + " ・ " + time + " ・ " + ageName(plan) };
      }
      if (bareCompare.test(q) && (base.view === "home" || (base.areaIds ?? base.places).length < 2))
        return { task: base, mode: "agent", issue: "clarify", operation: "clarify", q,
          question: "どの日付・時刻・地点と比べますか？ 例「翌週と比較」" };
      if (plan.areaIds || plan.view === "usual")
        return { task: plan, mode: "component", q, fixedArea: plan.areaIds?.length === 1 && period.explicit };
      const decision = resolveRequest(q, base, plan, period);
      if (decision) return decision;
    }
    const task = prepare(plan);
    const issue = plan.blocked
      ? "limit"
      : notice
        ? "notice"
        : noSource
          ? "outside"
          : plan.view === "help"
            ? "unknown"
            : null;
    const mode = issue || explain ? "agent" : "component";
    const request = { task, mode, issue, notice, q, multi };
    if (pending && task.view === "chart" && /グラフ|折れ線|推移|時系列|時間別/.test(pending))
      request.purpose = "read.series";
    if (issue === "notice" && !period.issue) {
      const time = readTime(q, base.hour, undefined, first);
      if (time.kind === "ask" && time.question === notice) {
        if (time.from != null) {
          request.clarify = "end";
          Object.assign(task, { from: time.from, to: 23, hour: time.from });
        } else if (time.to != null) {
          request.clarify = "start";
          Object.assign(task, { from: first, to: time.to, hour: first });
        }
      } else if (plan.view === "usual" && notice.includes("合計と1時間あたり")) request.clarify = "aggregation";
    }
    return request;
  }

  function describe(req) {
    const { task, comparison, operation, issue } = req;
    const slots = req.slots ?? comparison?.slots;
    const previousWeek = comparison?.kind === "dates" && comparison.dates[0] === priorDate(task);
    const baseline = slots ? "pair" : task.view === "usual" ? "usual"
      : task.view === "event" || operation === "rate" || previousWeek ? "week" : null;
    const need = issue ? "clarify" : req.mode === "component" ? "direct" : operation ?? "explain";
    const purpose = req.purpose ?? (req.rate || (baseline === "usual" && isChangeRate(req.q)) ? "compare.rate"
      : comparison && comparison.kind !== "weekday" ? "compare.difference"
      : baseline && !issue && need === "direct" ? "compare.difference"
      : purposeForTurn({ text: req.q, need, candidate: task }));
    // The event card also shows ordinary week-over-week comparisons.
    const eventQuery = task.view === "event" && asksEvent(req.q);
    return { ...req, purpose, ...(eventQuery && { eventQuery }), task: issue ? task : { ...task, baseline, slots } };
  }

  // Routes are suggestions. Only the active snapshot and locally checked
  // observations supply operands. Never apply a partial restoration.
  async function followRoute(text, base, signal, decision, original) {
    const q = normalize(text);
    const ask = () => describe({ task: base, mode: "agent", operation: "clarify", issue: "unknown",
      question: "どの地点・日付・時間・属性を使いますか？", q });
    if (original.pending || original.issue === "limit" || original.issue === "unavailable") return original;
    if (decision.route === "clarify") {
      return !original.issue && /別のに|何か違う|まだ決めて|どれだっけ|あれに|どっちだっけ/.test(q) ? ask() : original;
    }
    if (decision.route === "reuse" || decision.route === "analyze") {
      if (original.comparison) return original;
      const dates = recentDates(base);
      const match = /^(?:両日|その2日|この2日|さっきの2日)の(\d{1,2})時台?(?:の)?(?:差|比較|違い)(?:だけ)?(?:見せて|教えて|を見せて)?[?。!]*$/.exec(q);
      if (dates && match && decision.route === "reuse") {
        const hour = +match[1];
        if (hour > 23 || dates.some(d => hour < firstObservationHour(d))) return ask();
        const plan = { ...base, metric: "hour", hour, from: firstObservationHour(base.date), to: 23 };
        return describe(dateRequest(q, plan, dates));
      }
      if (dates && /^(?:両日|この2日|その2日|この時間)の?(?:差|違い|比較)(?:は|を)?(?:なぜ|どうして|教えて|見せて)?[?。!]*$/.test(q))
        return describe(dateRequest(q, base, dates));
      if (decision.route === "analyze" && dates && reason.test(q) &&
          /^(?:両日|その2日|さっきの2日|この2日)の(?:差|違い|増減)(?:の)?(?:理由|原因|背景|要因)(?:は|を教えて)?[?。!]*$/.test(q))
        return describe(dateRequest(q, base, dates));
      return original;
    }
    if (!["restore", "interpret"].includes(decision.route) || original.issue === "notice") return original;
    const interpreting = decision.route === "interpret";
    const history = interpreting ? log.slice(-8) : log;
    const valid = e => e?.result && !e.issue && e.result.version === base.version &&
      !e.result.areaIds && !e.result.slots && !e.result.forecast && e.result.places.length === 1;
    if (base.forecast || base.areaIds || base.slots || /比較|比べ|差|予測|解除|ランキング|グラフ|ではなく|じゃなく/.test(q)) return ask();
    if (!interpreting && !/最初|はじめ|一つ前|ひとつ前|元の|さっき/.test(q)) return original;
    const first = history.findIndex(e => !e.issue && !e.manual);
    const back = /最初|はじめ/.test(q) ? first : history.length - 2;
    const fields = { place: /場所|地点/.test(q), time: /時間|時刻|時台/.test(q),
      date: /日付|日にち|最初の日/.test(q), age: /年代|性別|属性/.test(q) && !/全年代|全体/.test(q) };
    const named = findPlaces(q);
    if (named.length) fields.place = true;
    if (/しない|じゃない|ではない|戻さず|以外|\d+時|\d+代|\d+日|男性|女性/.test(q) ||
        (!interpreting && /\d+回目|\d+番目|\d+つ前/.test(q))) return ask();
    const refs = interpreting ? decision.refs : Object.fromEntries(Object.keys(fields).filter(k => fields[k]).map(k => [k, back]));
    if (!refs || !Object.keys(refs).length || Object.keys(refs).some(k => !fields[k])) return ask();
    if (interpreting) {
      const keep = { place: /(?:今|現在)の(?:場所|地点)/, date: /(?:今|現在)の日/,
        time: /(?:今|現在)の時/, age: /(?:今|現在)の(?:年代|性別|属性)/ };
      if (Object.keys(fields).some(k => fields[k] && keep[k].test(q) === (k in refs))) return ask();
    }
    const task = { ...base, view: "when", baseline: null, slots: undefined };
    for (const [key, index] of Object.entries(refs)) {
      const item = history[index];
      if (!valid(item)) return ask();
      const p = item.result;
      if (key === "place") {
        if (named.length && (named.length !== 1 || named[0] !== p.places[0])) return ask();
        Object.assign(task, { places: p.places, area: null, all: false });
      }
      if (key === "date") task.date = p.date;
      if (key === "time") Object.assign(task, { hour: p.hour, metric: p.metric, from: p.from, to: p.to });
      if (key === "age") task.age = p.age;
    }
    if (/全年代|全体で/.test(q)) task.age = null;
    if (task.places.some(p => !sites.includes(p))) return ask();
    if (!calendar.observed.has(task.date) || task.places.length !== 1 ||
        (rangeMode(task) ? task.from : task.hour) < firstObservationHour(task.date)) return ask();
    await data.ensure(task.date, signal);
    signal.throwIfAborted();
    if (task.age != null && !data.days.get(task.date)?.hasAttributes) return ask();
    return describe({ task: prepare(task), mode: "component", purpose: "read.value", q });
  }

  async function route(text, base, signal, decision, original) {
    if (decision && original) return followRoute(text, base, signal, decision, original);
    const pending = pendingQuestion(text, base);
    if (!pending && import.meta.env?.VITE_CONTEXT_OPERATIONS !== "false" && import.meta.env?.VITE_LEGACY_ROUTING !== "true") {
      const resolved = await resolveContext({ q: normalize(text), base, log, data, signal, dateRequest, readRequest });
      if (resolved) {
        for (const option of resolved.options ?? []) option.request = describe(option.request);
        return describe(resolved);
      }
    }
    const req = await readRequest(text, pending ? last.resume : base, signal, pending);
    return describe(pending ? { ...req, pending } : req);
  }

  // All button values are local tokens. Never accept a component, plan, or
  // numeric result from the model. Reconstruct the request, then revalidate.
  async function resolveChoiceRequest(req, choice, committed, signal) {
    signal.throwIfAborted();
    if (!req.issue || !clarificationChoices(req).some(([token]) => token === choice))
      throw new Error("Unexpected clarification choice");
    const task = req.pendingTask ?? req.task;
    const inputs = {
      end: choice + "時台まで", start: choice + "時台から",
      aggregation: choice === "sum" ? "合計で" : "1時間あたりで",
      attribute: "全体で", least: choice === "top" ? "表示中の上位5地点" : "全地点",
    };
    let next;
    if (req.clarify === "hour" || (req.clarify === "intent" && choice === "share")) {
      const ratio = req.pendingRatio;
      if (!Number.isFinite(ratio) || ratio < 0 || ratio > 100) throw new Error("Invalid factor");
      const parameters = req.parameters ?? { factor: ratio / 100, outputUnit: "件", rounding: "none" };
      if (req.clarify === "intent" && req.pendingSlots)
        return { ...req, clarify: "hour", parameters, purpose: "derive.proportion",
          question: req.pendingSlots.join("時台と") + "時台のどちらで試算しますか？" };
      const hour = req.clarify === "hour" ? { hour: choice, metric: "hour" } : {};
      next = describe({ task: { ...task, ...hour, view: "chart", goal: null }, operation: "share",
        mode: "agent", q: req.q, ratio, parameters });
    } else if (choice === "rate" || choice === "week") {
      const baseline = committed.baseline ?? (committed.view === "event" ? "week" : committed.view === "usual" ? "usual" : null);
      const question = choice === "week" || baseline === "week" ? "前週との増減率" :
        baseline === "usual" ? "普段との増減率" : "増減率";
      next = await route(question, { ...task, slots: req.pendingSlots ?? committed.slots }, signal);
    } else {
      const answer = inputs[req.clarify];
      if (!answer) throw new Error("Invalid clarification");
      // Build the continuation from this specific request only, so no stale
      // draft or previous card can contribute its pending conditions.
      const entry = { query: req.q, result: committed, resume: task, issue: req.issue,
        clarify: req.clarify, resumeForecast: req.resumeForecast };
      next = await createConversation(data, pair, [entry]).route(answer, committed, signal);
    }
    if (next.issue || next.mode === "component") return next;
    const tool = { share: "comparePlaces", rate: "comparePlaces", minimum: "comparePlaces", hours: "timeSeries" }[next.operation];
    if (!tool) throw new Error("Invalid clarification operation");
    return { ...next, tool: { name: tool, operation: next.operation } };
  }
  function fallback(req, base) {
    const { task: pl, issue, q, notice, multi } = req;
    if (issue === "unavailable") return {
      title: "この条件では集計できません", body: "対象を特定できないため、地図の条件は変更していません。",
    };
    if (!issue && !req.tool) throw new Error("Missing analysis tool");
    if (req.analysis && req.operation === "explain") {
      const { week, usual, context, focus } = req.analysis;
      const amount = n => n == null ? "欠測" : fmt(Math.round(n * 10) / 10) + units(pl);
      const facts = usual.map(({ id, average, validDays }) => name(byId(id)) +
        "の過去4週の同曜日平均は" + (validDays ? amount(average) + "（有効" + validDays + "日）" : "算出不可") + "。");
      const refs = ["富山市 AIカメラ人流データ ・ " + ageName(pl) + " ・ " + timeLabel(pl) + (usual.length ? " ・ 前週と過去4週の同曜日" : " ・ 前週")];
      if (context?.rain != null && context.priorRain != null) {
        facts.push("同時刻の降水量は前週" + context.priorRain + "mm、当日" + context.rain + "mm。");
        refs.push("気象観測（時間別降水量）");
      }
      if (context?.festival) {
        facts.push("近くで「" + data.festival.event.eventName + "」が開催予定の時間帯でした。");
        refs.push("催しの開催予定");
      }
      for (const row of context?.scheduledDepartures ?? []) {
        if (row.departures == null) continue;
        facts.push(name(byId(row.id)) + "の最寄り電停は" + row.departures + "本の発車予定です。乗降実績は不明です。");
        if (!refs.includes("市内電車 GTFS")) refs.push("市内電車 GTFS");
      }
      const hypothesis = focus === "festival" ? "催しが影響した可能性があります。開催のない同曜日も確認してください。"
        : focus === "rain" ? "雨の違いが影響した可能性があります。降水量が近い同曜日も確認してください。"
        : "要因は特定できません。周辺施設の営業状況や当日の行事を確認してください。";
      return {
        title: usual.length ? "前週と過去4週の同じ曜日で比較" : "前週との比較",
        body: week.map(({ id, before, current, difference }) => name(byId(id)) + "は" +
          (difference == null ? day(priorDate(pl)) + "が" + amount(before) + "、" + day(pl.date) + "が" + amount(current) + "で比較できません。"
            : day(priorDate(pl)) + "の" + amount(before) + "から" + day(pl.date) + "の" + amount(current) +
              "（差 " + signed(Math.round(difference * 10) / 10) + units(pl) + "）。")).join(""),
        facts, refs, advice: hypothesis,
      };
    }
    if (req.tool && !["compare", "series", "access"].includes(req.tool.operation))
      return computeReply({ ...req, operation: req.tool.operation });
    if (req.operation === "clarify") return computeReply(req);
    if (issue === "limit") {
      const [title, body] = blockedCopy[pl.blocked];
      return {
        title,
        body,
        advice:
          pl.blocked === "future"
            ? "「最新の実測を見せて」と入力してください。"
            : pl.blocked === "path"
              ? "「2地点の通過数を比較」と入力すると、それぞれの人通りを確認できます。"
              : "",
      };
    }
    if (issue === "notice")
      return {
        title: "条件を確認させてください",
        body: notice,
        advice: /別集計/.test(notice) ? "「30代だけ」「女性だけ」のように続けてください。" : "",
      };
    if (issue === "outside")
      return {
        title: "このデータだけでは確認できません",
        body: "収録しているのは富山市中心部の通過数、天気、催し、路面電車の予定です。",
        advice: "「" + name(base.places[0]) + "の人通り」なら、時間ごとに確認できます。",
      };
    if (issue === "unknown") {
      if (/ありがとう|助かる/.test(q)) return { title: "どういたしまして。", body: "今の地図を残しておきます。" };
      return {
        title: "もう少し詳しく教えてください",
        body:
          base.view === "home"
            ? "どの場所で、何を知りたいですか？　「富山駅と総曲輪の人通りを比較」や「30代向けのカフェを出すなら？」のように書けます。"
            : siteNames(base) +
              "の条件を残しています。人通りの多い時間、前週との差、出店の相談など、どれを知りたいですか？",
      };
    }
    const reply = analyze(pl);
    if (!reply) return { title: "地図の範囲を変更しました", body: "" };
    if (reason.test(q) && pl.view !== "tram" && pl.view !== "rank" && pl.places.every((p) => read(pl, p) != null)) {
      const dayGap = pl.places.map((p) => compareDays(pl, p));
      const during = hasFestival(pl) &&
        (rangeMode(pl) ? pl.from <= 15 && pl.to >= 10 : pl.hour >= 10 && pl.hour <= 15) &&
        pl.places.some((p) => p.locationId === "17");
      if (
        pl.goal === "shop" &&
        pl.places.length === 2 &&
        (/なぜそこ|その理由|おすすめの理由|選んだ理由|判断の根拠/.test(q) ||
          (/^(なぜ|なんで|どうして|理由は|根拠は)[?。]*$/.test(q) &&
            last?.mode === "agent" &&
            !last.issue &&
            base.view !== "event"))
      ) {
        reply.title = "下見先を選んだ根拠";
        reply.advice += " 通過数だけで売上の差は断定できません。";
      } else {
        reply.title = "通過数の差だけでは、原因は断定できません";
        if (dayGap.every((x) => x.diff != null)) {
          reply.body = pl.places
            .map(
              (p, i) =>
                name(p) +
                "は" + day(priorDate(pl)) + "の" +
                fmt(dayGap[i].before) +
                units(pl) +
                "から" + day(pl.date) + "の" +
                fmt(dayGap[i].now) +
                units(pl) +
                "に変わりました。",
            )
            .join("");
          reply.facts = [];
        }
        reply.advice = during
          ? "6/13は近くのグランドプラザで催しがあり、影響した可能性があります。催しのない別の土曜とも比べると、普段の傾向を確かめられます。"
          : "通過数だけでは原因は分かりません。曜日をそろえた別の日のデータや、周辺施設・電停の利用状況も必要です。";
        if (during) reply.refs = [...new Set([...(reply.refs || []), data.festival.event.eventName + " ・ 6/13 10:30〜16:00"])];
      }
    }
    if (/まとめ|要約|一言で/.test(q)) return { ...reply, facts: [], advice: "" };
    if (multi && pl.view === "event" && !rangeMode(pl) && /電停/.test(q)) {
      const trains = tramData(pl);
      if (trains) reply.facts.push(...trains.rows.map(([p, s]) => p + "の最寄り　" + s + "（予定）"));
    }
    return reply;
  }
  function concise(pl) {
    const a = pl.places[0],
      v = read(pl, a);
    const caption = pl.places.map((p) => name(p) + " " + fmt(read(pl, p)) + units(pl)).join("、");
    if (pl.view === "map")
      return pl.all ? "全域を表示しました。" : pl.zoom > 0 ? "地図を拡大しました。" : "地図を縮小しました。";
    if (pl.view === "event")
      return pl.places
        .map((p) => {
          const diff = compareDays(pl, p).diff;
          return (
            name(p) +
            (diff === null
              ? "は前週との比較に必要な値がそろいません。"
              : "は" + day(priorDate(pl)) + "に比べて" + day(pl.date) + "が" +
                (diff === 0 ? "同数" : fmt(Math.abs(diff)) + units(pl) + (diff > 0 ? "多かった" : "少なかった")) +
                "です。")
          );
        })
        .join("");
    if (pl.view === "tram")
      return (
        tramData(pl)
          ?.rows.map(([p, s]) => p + "の最寄りは" + s + "（予定）")
          .join("。") || "最寄りの電停を確認できません。"
      );
    if (pl.view === "rank") {
      const first = order(pl)[0];
      return first
        ? name(first) + "が" + fmt(read(pl, first)) + units(pl) + "で最多です。"
        : "この条件には有効な観測値がありません。";
    }
    if (pl.view === "weather") {
      const w = currentWeather(pl);
      return pl.hour + "時の富山は" + w.temp + "℃、降水量は" + w.rain + "mmです。";
    }
    if (pl.places.some((p) => read(pl, p) == null))
      return "この条件で集計できない地点があります。未計測の値はゼロに含めていません。";
    if (pl.metric === "peak")
      return span(pl) + "の" + (pl.places.length > 1 ? "2地点合計の" : "") + "ピークは" + pl.hour + "時台です。";
    if (pl.places.length === 1) return name(a) + "の延べ通過数は" + fmt(v) + units(pl) + "です。";
    const diff = delta(v, read(pl, pl.places[1]));
    return diff === 0
      ? caption + "で同数です。"
      : name(pl.places[diff > 0 ? 0 : 1]) + "が" + fmt(Math.abs(diff)) + units(pl) + "多いです。";
  }

  function analyze(pl) {
    const [a, b] = pl.places,
      time = timeLabel(pl),
      unit = units(pl),
      age = ageName(pl);
    const current = pl.places.map((p) => read(pl, p)),
      topHour = peak(pl);
    const week = pl.places.map((p) => compareDays(pl, p)),
      both = week.every((x) => x.diff != null);
    const w = currentWeather(pl),
      other = currentWeather({ ...pl, date: priorDate(pl) });
    const facts = [],
      refs = [];
    let title = "",
      body = "",
      advice = "";
    const detail = (p) => p.displayName;
    const num = (v) => fmt(v) + unit;
    const totalMode = rangeMode(pl);
    if (pl.view === "map") return null;
    if (pl.view === "tram") {
      const info = tramData(pl);
      title = info ? pl.hour + "時台の発車予定" : "電停情報がありません";
      body = info?.rows.map(([p, r]) => p + "から最寄りは" + r + "。").join("") ?? "別の地点を選んでください。";
      advice = "距離は直線距離です。実際の乗降や混み具合は現地で確認してください。";
      refs.push("地点別電車アクセス、電停別の予定ダイヤ");
    } else if (pl.view === "rank") {
      const sorted = order(pl),
        leader = sorted[0];
      title = leader ? name(leader) + "が最多の" + num(read(pl, leader)) : "有効な観測地点がありません";
      body =
        (pl.area === "1" ? "富山駅周辺" : pl.area === "2" ? "総曲輪・西町" : "全域") +
        "の" +
        pool(pl).length +
        "地点中、" +
        sorted.length +
        "地点を比較。";
      if (sorted[1]) body += "2位は" + name(sorted[1]) + "で" + num(read(pl, sorted[1])) + "です。";
      advice = "上位の地点で歩道の幅や人の滞留を確認すると、現地調査の候補を絞れます。";
    } else if (pl.view === "event") {
      title =
        both && pl.places.length === 1 ? name(a) + "は前週比 " + signed(week[0].diff) + unit : day(priorDate(pl)) + " と " + day(pl.date) + " の比較";
      body = week
        .map(
          (x, i) =>
            name(pl.places[i]) +
            "は" +
            (x.diff == null
              ? "一部の値がなく比較できません。"
              : day(priorDate(pl)) + "に" +
                num(x.before) +
                "、" + day(pl.date) + "に" +
                num(x.now) +
                (x.diff === 0 ? "で同数" : b ? "（" + signed(x.diff) + unit + "）" : "") +
                "でした。"),
        )
        .join("");
      if (!totalMode && other.temp !== "—" && w.temp !== "—")
        body +=
          "" +
          pl.hour +
          "時の気温は前週" +
          other.temp +
          "℃、当日" +
          w.temp +
          "℃でした。";
      if (hasFestival(pl)) {
        advice = "6/13はグランドプラザで催しがありました。差のすべてを催しの影響とは判断できません。";
        refs.push(data.festival.event.eventName + "（6/13 10:30〜16:00）");
      }
      if (pl.goal === "sales") advice += "試食の反応は、同じ時間帯の配布数と購入数を記録して比べましょう。";
      refs.push("前週 " + priorDate(pl) + " の同じ時間帯の実測と比較");
      if (!totalMode && other.temp !== "—" && w.temp !== "—") refs.push("気象庁 富山地方気象台");
    } else if (current.includes(null)) {
      const unavailable = pl.places.filter((p, i) => current[i] == null);
      title = "有効な値がそろいません";
      body = unavailable
        .map(
          (p) =>
            name(p) +
            (p.supportsAttributes === false && pl.age != null
              ? "は属性の集計に非対応です。"
              : "に欠測または未分類の時間があります。"),
        )
        .join("");
      advice = "データなしと通過数ゼロは区別しています。";
    } else {
      const diff = delta(current[0], current[1] ?? 0),
        winner = diff > 0 ? a : b;
      title = b
        ? diff === 0
          ? "2地点とも" + num(current[0])
          : name(winner) + "が" + num(Math.abs(diff)) + "多い"
        : name(a) + "の通過数は" + num(current[0]);
      const periodText = totalMode ? span(pl) + (pl.metric === "sum" ? "の合計" : "の1時間平均") : pl.hour + "時台";
      body =
        day(pl.date) +
        "の" +
        periodText +
        "で、" +
        age +
        "の延べ通過数は" +
        pl.places.map((p, i) => name(p) + "が" + num(current[i])).join("、") +
        "でした。";
      if (pl.view === "weather") {
        body +=
          pl.hour + "時の気温は" + w.temp + "℃、降水量は" + w.rain + "mm。前週の同じ時刻は" + other.temp + "℃でした。";
        refs.push("気象庁 富山地方気象台（選択中の時刻）");
      } else if (pl.metric === "peak" && topHour != null) {
        title = span(pl) + "の" + (b ? "2地点合計" : "通過数") + "ピークは" + topHour + "時台";
      } else if (totalMode && b) {
        const wins = [[], []];
        for (let i = pl.from; i <= pl.to; i++) {
          const gap = read(pl, a, i) - read(pl, b, i);
          if (gap) wins[gap > 0 ? 0 : 1].push(i);
        }
        if (wins.every((x) => x.length) && pl.to - pl.from <= 5) {
          const slot = (times) => times.join("・") + "時台";
          body += slot(wins[0]) + "は" + name(a) + "、" + slot(wins[1]) + "は" + name(b) + "が上回りました。";
        } else
          body +=
            name(a) + "が上回ったのは" + wins[0].length + "時間、" + name(b) + "は" + wins[1].length + "時間です。";
      }
      if (both) {
        facts.push("前週比　" + week.map((x, i) => name(pl.places[i]) + " " + signed(x.diff) + " " + unit).join(" / "));
      }
      if (
        hasFestival(pl) &&
        pl.places.some((p) => p.locationId === "17") &&
        (totalMode ? pl.from <= 15 && pl.to >= 10 : pl.hour >= 10 && pl.hour <= 15)
      ) {
        advice = "この時間帯には総曲輪の近くで催しがありました。前週とも比べてみましょう。";
        refs.push(data.festival.event.eventName + "（グランドプラザ）");
      } else advice = pl.forecast ? "観測地点での延べ通過数の予測です。" : "観測地点を通った延べ件数です。来店人数や売上は分かりません。";
      if (pl.goal === "shop" && b && diff) {
        title = "下見するなら、まず" + name(winner) + "へ";
        const prior = week[0].before - week[1].before;
        const stable = both && Math.sign(diff) === Math.sign(prior);
        advice =
          (stable
            ? "前週も" +
              name(winner) +
              "が" +
              num(Math.abs(delta(week[0].before, week[1].before))) +
              "多く、両日とも同じ地点が上回っています。"
            : "人通りを重視した場合の候補です。") +
          (hasFestival(pl) && pl.places.some((p) => p.locationId === "17")
            ? "6/13は総曲輪で催しもあったため、"
            : "") +
          "現地で店の見え方と立ち止まりやすさを確認しましょう。";
      }
      if (pl.goal === "sales")
        advice =
          "通過数から商品の好みや販売数は分かりません。少量の試食を用意し、配布数と購入数を同じ時間帯で記録してみましょう。";
      if (pl.goal === "city") advice = "歩行者の流れと滞留状況を現地で確認し、予定ダイヤと照らし合わせましょう。";
    }
    if (pl.view !== "tram") {
      refs.unshift(pl.forecast ? "発行済みの人流予測" : "富山市 AI カメラ人流データ ・ " + age + "の延べ通過数");
      if (totalMode)
        refs.push(
          span(pl) +
            "の" +
            (pl.to - pl.from + 1) +
            "時間" +
            (pl.metric === "mean" ? "平均（小数第1位）" : "合計") +
            "。1時間でも値が欠けると集計対象外。",
        );
      if (pl.metric === "peak") refs.push("全地点の値がそろった時刻を比較。同数の場合は最初の時刻。");
      if (facts.length) refs.push("前週比は" + pl.date + "から" + priorDate(pl) + "の同じ条件の実測を引いた差");
    }
    return { title, body, advice, refs, facts, locations: pl.places.map(detail) };
  }

  function areaAnswer(pl) {
    const groups = pl.areaIds.map(id => ({
      label: id === "1" ? "富山駅周辺" : "総曲輪・西町",
      ...areaTotal(pl, id),
    }));
    const [a, b] = groups;
    let body = "各地点の延べ通過数を合計しました。";
    if (a.value != null && b?.value != null) {
      const diff = delta(a.value, b.value);
      body = diff === 0 ? "両エリアの通過数は同じです。" :
        (diff > 0 ? a : b).label + "の方が" + fmt(Math.abs(diff)) + units(pl) + "多いです。";
    }
    return {
      label: "エリア合計",
      body,
      table: {
        head: ["エリア", "地点数", "延べ通過数"],
        rows: groups.map(g => [g.label, g.sites.length, g.value == null ? "—" : fmt(g.value) + units(pl)]),
      },
      refs: [
        "富山市 AI カメラの通過数です。同じ人が複数の地点を通ると、その都度数えます。",
        "指定した時間帯の値がすべてそろう地点を集計しています。" +
          (pl.metric === "mean" ? "全地点の合計を時間数で割った平均です。" : ""),
        ...groups.map(g => g.label + "（" + g.sites.length + "地点） " + g.sites.map(p => p.displayName).join(" / ")),
      ],
    };
  }

  return {
    areaAnswer,
    delta,
    signed,
    name,
    fmt,
    day,
    byId,
    rangeMode,
    metricName,
    span,
    timeLabel,
    units,
    read,
    pool,
    order,
    planMap,
    compareDays,
    peak,
    normalize,
    candidates,
    pairFor,
    condition,
    siteNames,
    prepare,
    route,
    resolveChoiceRequest,
    computeReply,
    fallback,
    concise,
    usualAnswer,
    tramData,
  };
}
